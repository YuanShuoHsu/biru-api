import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { PGlite } from '@electric-sql/pglite';
import type { AuthService } from '@thallesp/nestjs-better-auth';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import type { Auth } from '../../auth/index.js';
import {
  catalogItem,
  catalogItemComboGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../../db/schema/catalog.js';
import * as schema from '../../db/schema/index.js';
import {
  menu,
  menuItem,
  menuItemAddOn,
  menuSection,
  modifier,
  modifierGroup,
  offer,
} from '../../db/schema/menus.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { type AuthRequest, RolesGuard } from './roles.guard.js';

const guardFor = ({
  userRole,
  memberRole,
  closed = false,
  twoFactorEnabled = true,
  loginMethod = 'twoFactor',
  impersonatedBy = null,
}: {
  userRole: string;
  memberRole?: 'owner' | 'admin' | 'member';
  closed?: boolean;
  twoFactorEnabled?: boolean;
  loginMethod?: string | null;
  impersonatedBy?: string | null;
}) => {
  const authService = {
    api: {
      getSession: vi.fn().mockResolvedValue({
        user: { id: 'user', role: userRole, twoFactorEnabled },
        session: { loginMethod, impersonatedBy },
      }),
    },
  };
  const db = {
    query: {
      member: {
        findFirst: vi
          .fn()
          .mockResolvedValue(memberRole ? { role: memberRole } : undefined),
      },
      organization: {
        findFirst: vi
          .fn()
          .mockResolvedValue({ closedAt: closed ? new Date() : null }),
      },
    },
  };

  return new RolesGuard(
    new Reflector(),
    authService as unknown as AuthService<Auth>,
    db as unknown as DrizzleDB,
  );
};

const contextFor = (
  action: Record<string, string[]> | undefined,
  method = 'GET',
) => {
  const request = {
    headers: {},
    method,
    params: { organizationId: 'org' },
  } as unknown as AuthRequest;
  const handler = () => undefined;
  Reflect.defineMetadata(
    'roles',
    { action, organizationParam: 'organizationId' },
    handler,
  );

  const context = {
    getClass: () => class {},
    getHandler: () => handler,
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;

  return { context, request };
};

describe('RolesGuard', () => {
  it('lets a platform admin who is not a member act as the owner', async () => {
    const { context, request } = contextFor({ organization: ['update'] });

    await expect(
      guardFor({ userRole: 'admin' }).canActivate(context),
    ).resolves.toBe(true);
    expect(request.memberRole).toBe('owner');
    expect(request.organizationId).toBe('org');
  });

  it('lets a platform admin who is a lower-role member act as the owner', async () => {
    const { context, request } = contextFor({ organization: ['update'] });

    await expect(
      guardFor({ userRole: 'admin', memberRole: 'member' }).canActivate(
        context,
      ),
    ).resolves.toBe(true);
    expect(request.memberRole).toBe('owner');
  });

  it('rejects a user who is not a member', async () => {
    const { context } = contextFor(undefined);

    await expect(
      guardFor({ userRole: 'user' }).canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects a member without the action', async () => {
    const { context } = contextFor({ organization: ['update'] });

    await expect(
      guardFor({ userRole: 'user', memberRole: 'member' }).canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects with the forbidden code', async () => {
    const { context } = contextFor({ organization: ['update'] });

    await expect(
      guardFor({ userRole: 'user', memberRole: 'member' }).canActivate(context),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
  });

  it.each(['twoFactor', 'trustedDevice', 'passkey'])(
    'lets a member whose session signed in with %s through',
    async (loginMethod) => {
      const { context } = contextFor(undefined);

      await expect(
        guardFor({
          userRole: 'user',
          memberRole: 'member',
          loginMethod,
        }).canActivate(context),
      ).resolves.toBe(true);
    },
  );

  it.each([
    ['two-step verification is off', { twoFactorEnabled: false }],
    ['the session signed in with a password', { loginMethod: 'password' }],
    ['the session signed in with Google', { loginMethod: 'social' }],
    ['the session has no login method', { loginMethod: null }],
  ])(
    'requires two-step verification from a member and a platform admin when %s',
    async (_, session) => {
      for (const roles of [
        { userRole: 'user', memberRole: 'owner' as const },
        { userRole: 'admin' },
      ]) {
        const { context } = contextFor(undefined);

        await expect(
          guardFor({ ...roles, ...session }).canActivate(context),
        ).rejects.toMatchObject({
          status: 403,
          response: { error: 'Forbidden', code: 'twoFactorRequired' },
        });
      }
    },
  );

  it.each([
    ['twoFactor', true],
    [null, false],
    ['password', false],
  ] as const)(
    'judges an impersonated member session by the login method of the platform admin who started it (%s)',
    async (loginMethod, allowed) => {
      const { context } = contextFor(undefined);
      const result = guardFor({
        userRole: 'user',
        memberRole: 'member',
        twoFactorEnabled: false,
        loginMethod,
        impersonatedBy: 'admin',
      }).canActivate(context);

      if (allowed) await expect(result).resolves.toBe(true);
      else
        await expect(result).rejects.toMatchObject({
          response: { code: 'twoFactorRequired' },
        });
    },
  );

  it('rejects a non-member without two-step verification as forbidden', async () => {
    const { context } = contextFor(undefined);

    await expect(
      guardFor({ userRole: 'user', twoFactorEnabled: false }).canActivate(
        context,
      ),
    ).rejects.toMatchObject({ response: { code: 'forbidden' } });
  });

  it.each<Record<string, string[]>>([
    { refund: ['create'] },
    { invoice: ['void'] },
  ])(
    'still lets a closed organization refund and void invoices (%o)',
    async (action) => {
      const { context } = contextFor(action, 'POST');

      await expect(
        guardFor({
          userRole: 'user',
          memberRole: 'member',
          closed: true,
        }).canActivate(context),
      ).resolves.toBe(true);
    },
  );

  it('still lets the owner of a closed organization record its tax suspension or deregistration', async () => {
    const { context } = contextFor({ taxRegistration: ['update'] }, 'PUT');

    await expect(
      guardFor({
        userRole: 'user',
        memberRole: 'owner',
        closed: true,
      }).canActivate(context),
    ).resolves.toBe(true);
  });

  it('still lets a closed organization record a cash device collection', async () => {
    const { context } = contextFor({ cashDevice: ['collection'] }, 'POST');

    await expect(
      guardFor({
        userRole: 'user',
        memberRole: 'member',
        closed: true,
      }).canActivate(context),
    ).resolves.toBe(true);
  });

  it.each([
    ['create'],
    ['update'],
    ['delete'],
    ['refill'],
    ['collection', 'refill'],
  ])(
    'keeps other cash device writes (%s, %s) blocked in a closed organization',
    async (...actions) => {
      const { context } = contextFor({ cashDevice: actions }, 'POST');

      await expect(
        guardFor({
          userRole: 'user',
          memberRole: 'owner',
          closed: true,
        }).canActivate(context),
      ).rejects.toThrow(/read-only/);
    },
  );

  it('keeps a closed organization read-only for a platform admin', async () => {
    const { context } = contextFor({ menu: ['update'] }, 'PATCH');

    await expect(
      guardFor({ userRole: 'admin', closed: true }).canActivate(context),
    ).rejects.toThrow(/read-only/);
  });
});

describe('RolesGuard 由路由參數找門市', () => {
  let client: PGlite;
  let db: DrizzleDB;

  const guardAs = (userId: string, role = 'user') =>
    new RolesGuard(
      new Reflector(),
      {
        api: {
          getSession: vi.fn().mockResolvedValue({
            user: { id: userId, role, twoFactorEnabled: true },
            session: { loginMethod: 'twoFactor' },
          }),
        },
      } as unknown as AuthService<Auth>,
      db,
    );

  const paramContext = (organizationParam: string, value: string) => {
    const request = {
      headers: {},
      method: 'GET',
      params: { [organizationParam]: value },
    } as unknown as AuthRequest;
    const handler = () => undefined;
    Reflect.defineMetadata(
      'roles',
      { action: { menu: ['read'] }, organizationParam },
      handler,
    );
    const context = {
      getClass: () => class {},
      getHandler: () => handler,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    return { context, request };
  };

  const itemContext = (menuItemId: string) =>
    paramContext('menuItemId', menuItemId);

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, email, first_name) values
        ('amy', 'amy', 'amy@example.com', 'Amy'),
        ('bob', 'bob', 'bob@example.com', 'Bob');
      insert into member (id, organization_id, user_id, role, created_at) values
        ('amy-biru', 'biru', 'amy', 'member', now()),
        ('bob-other', 'other', 'bob', 'member', now());
    `);
    await pglite.insert(menu).values({
      id: 'menu',
      organizationId: 'biru',
      name: { 'zh-TW': '菜單' },
    });
    await pglite.insert(menuItem).values({
      id: 'unsectioned',
      menuId: 'menu',
      name: { 'zh-TW': '未分類品項' },
      sortOrder: 0,
    });
    await pglite.insert(menuSection).values({
      id: 'drinks',
      menuId: 'menu',
      name: { 'zh-TW': '飲品' },
    });
    await pglite.insert(menuItem).values({
      id: 'latte',
      menuId: 'menu',
      menuSectionId: 'drinks',
      name: { 'zh-TW': '拿鐵' },
      sortOrder: 0,
    });
    await pglite.insert(offer).values([
      { id: 'latte-offer', menuItemId: 'latte' },
      { id: 'drinks-offer', menuSectionId: 'drinks' },
    ]);
    await pglite.insert(menuItemAddOn).values({
      id: 'latte-addon',
      menuItemId: 'latte',
      addOnMenuItemId: 'unsectioned',
    });
    await pglite.insert(modifierGroup).values({
      id: 'sizes',
      menuId: 'menu',
      displayName: { 'zh-TW': '尺寸' },
    });
    await pglite.insert(modifier).values({
      id: 'large',
      modifierGroupId: 'sizes',
      // 覆寫列以自己的 menu_id 找門市
      menuId: 'menu',
      displayName: { 'zh-TW': '大杯' },
    });
    await pglite.insert(catalogSection).values([
      { id: 'brand-section', name: { 'zh-TW': '品牌分類' } },
      {
        id: 'biru-section',
        ownerOrganizationId: 'biru',
        name: { 'zh-TW': '本店限定' },
      },
    ]);
    await pglite.insert(catalogItem).values([
      {
        id: 'brand-item',
        catalogSectionId: 'brand-section',
        name: { 'zh-TW': '拿鐵' },
      },
      {
        id: 'biru-item',
        ownerOrganizationId: 'biru',
        catalogSectionId: 'biru-section',
        name: { 'zh-TW': '季節拿鐵' },
      },
    ]);
    await pglite.insert(catalogItemComboGroup).values([
      {
        id: 'brand-combo',
        catalogItemId: 'brand-item',
        displayName: { 'zh-TW': '飲品' },
      },
      {
        id: 'biru-combo',
        catalogItemId: 'biru-item',
        displayName: { 'zh-TW': '飲品' },
      },
    ]);
    await pglite.insert(catalogModifierGroup).values([
      { id: 'brand-group', displayName: { 'zh-TW': '甜度' } },
      {
        id: 'biru-group',
        ownerOrganizationId: 'biru',
        displayName: { 'zh-TW': '本店配料' },
      },
    ]);
    await pglite.insert(catalogModifier).values([
      {
        id: 'brand-modifier',
        catalogModifierGroupId: 'brand-group',
        displayName: { 'zh-TW': '半糖' },
      },
      {
        id: 'biru-modifier',
        catalogModifierGroupId: 'biru-group',
        displayName: { 'zh-TW': '桂花凍' },
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('沒有分類的品項也從它的菜單找到門市', async () => {
    const { context, request } = itemContext('unsectioned');

    await expect(guardAs('amy').canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('biru');
  });

  it.each([
    ['sectionId', 'drinks'],
    ['menuItemId', 'latte'],
    ['offerId', 'latte-offer'],
    ['offerId', 'drinks-offer'],
    ['addOnId', 'latte-addon'],
    ['groupId', 'sizes'],
    ['modifierId', 'large'],
    ['catalogSectionId', 'biru-section'],
    ['catalogItemId', 'biru-item'],
    ['catalogItemComboGroupId', 'biru-combo'],
    ['catalogModifierGroupId', 'biru-group'],
    ['catalogModifierId', 'biru-modifier'],
  ])('%s %s 沿著菜單找到門市', async (organizationParam, value) => {
    const { context, request } = paramContext(organizationParam, value);

    await expect(guardAs('amy').canActivate(context)).resolves.toBe(true);
    expect(request.organizationId).toBe('biru');
  });

  it('別家門市的成員仍然不能讀這個品項', async () => {
    const { context } = itemContext('unsectioned');

    await expect(guardAs('bob').canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('別家門市的成員不能動本店獨家分類', async () => {
    const { context } = paramContext('catalogSectionId', 'biru-section');

    await expect(guardAs('bob').canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('品牌分類沒有門市，連平台管理員也回 403', async () => {
    const { context } = paramContext('catalogSectionId', 'brand-section');

    await expect(
      guardAs('amy', 'admin').canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('別家門市的成員不能動本店獨家品項', async () => {
    const { context } = paramContext('catalogItemId', 'biru-item');

    await expect(guardAs('bob').canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('品牌品項沒有門市，連平台管理員也回 403', async () => {
    const { context } = paramContext('catalogItemId', 'brand-item');

    await expect(
      guardAs('amy', 'admin').canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('別家門市的成員不能動本店獨家套餐群組', async () => {
    const { context } = paramContext('catalogItemComboGroupId', 'biru-combo');

    await expect(guardAs('bob').canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('品牌套餐群組沒有門市，連平台管理員也回 403', async () => {
    const { context } = paramContext('catalogItemComboGroupId', 'brand-combo');

    await expect(
      guardAs('amy', 'admin').canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('別家門市的成員不能動本店獨家選項群組', async () => {
    const { context } = paramContext('catalogModifierGroupId', 'biru-group');

    await expect(guardAs('bob').canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('品牌選項群組沒有門市，連平台管理員也回 403', async () => {
    const { context } = paramContext('catalogModifierGroupId', 'brand-group');

    await expect(
      guardAs('amy', 'admin').canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('別家門市的成員不能動本店獨家選項', async () => {
    const { context } = paramContext('catalogModifierId', 'biru-modifier');

    await expect(guardAs('bob').canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('品牌選項沒有門市，連平台管理員也回 403', async () => {
    const { context } = paramContext('catalogModifierId', 'brand-modifier');

    await expect(
      guardAs('amy', 'admin').canActivate(context),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
