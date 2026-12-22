import type { ConfigService } from '@nestjs/config';

import { PGlite } from '@electric-sql/pglite';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { auditLog } from '../db/schema/audit.js';
import {
  catalogItem,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../db/schema/catalog.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { ImageStorageService } from '../images/image-storage.service.js';

import {
  CATALOG_IMPORT_KINDS,
  CatalogImportService,
  type CatalogImportKind,
} from './catalog-import.service.js';
import type { CatalogMenuEventsService } from './catalog-menu-events.service.js';
import { CatalogService } from './catalog.service.js';

const ORG = 'org';
const ACTOR = { id: 'amy', name: 'Amy', email: 'amy@example.com' };
const LANGUAGES = ['zh-TW', 'en', 'ja', 'ko', 'zh-CN'];

const columns = (field: string) =>
  LANGUAGES.map((language) => `${field}.${language}`).join(',');
const texts = (text: string) => LANGUAGES.map(() => text).join(',');
const name = (text: string) =>
  Object.fromEntries(LANGUAGES.map((language) => [language, text]));

const csv = (...lines: string[]) => Buffer.from(lines.join('\r\n'));

describe('CatalogImportService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let catalog: CatalogService;
  let service: CatalogImportService;
  const push = vi.fn();

  const run = (kind: CatalogImportKind, file: Buffer, dryRun?: boolean) =>
    service.import(kind, file, { dryRun, actor: ACTOR });

  const items = async () =>
    (await catalog.allItems()).map(({ name: text, ...row }) => ({
      ...row,
      name: text['zh-TW'],
    }));

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    catalog = new CatalogService(
      db as unknown as DrizzleDB,
      new ImageStorageService({
        get: () => undefined,
      } as unknown as ConfigService),
    );
    service = new CatalogImportService(db as unknown as DrizzleDB, catalog, {
      push,
    } as unknown as CatalogMenuEventsService);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    push.mockReset();
    await client.exec(
      'truncate audit_log, catalog_section, catalog_item, catalog_modifier_group, organization cascade',
    );
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(catalogSection).values([
      { id: 'coffee', name: name('咖啡'), sortOrder: 0 },
      {
        id: 'local',
        ownerOrganizationId: ORG,
        name: name('本店限定'),
        sortOrder: 0,
      },
    ]);
    await db.insert(catalogModifierGroup).values([
      { id: 'size', displayName: name('杯型'), sortOrder: 0 },
      { id: 'extra', displayName: name('加料'), sortOrder: 1 },
    ]);
  });

  it('範本依序匯入都可以原樣寫入', async () => {
    for (const kind of CATALOG_IMPORT_KINDS) {
      const { rows } = await run(kind, Buffer.from(service.template(kind)));

      expect(rows).toMatchObject([{ row: 2, errors: [] }]);
    }
    expect(await items()).toMatchObject([
      { name: '拿鐵', catalogSectionId: 'coffee', modifierGroupIds: ['extra'] },
    ]);
  });

  it('dryRun 只回傳每列結果，不寫入也不推送', async () => {
    const { rows } = await run(
      'sections',
      csv(columns('name'), texts('咖啡'), texts('甜點')),
      true,
    );

    expect(rows).toEqual([
      { row: 2, action: 'update', errors: [], name: '咖啡' },
      { row: 3, action: 'create', errors: [], name: '甜點' },
    ]);
    expect(await catalog.sections()).toHaveLength(2);
    expect(await db.select().from(auditLog)).toEqual([]);
    expect(push).not.toHaveBeenCalled();
  });

  it('新增的列依檔案順序排在最前面，重複匯入不會建出兩份', async () => {
    const file = csv(columns('name'), texts('主餐'), texts('甜點'));
    await run('sections', file);
    await run('sections', file);

    const brand = await db
      .select({ id: catalogSection.id, name: catalogSection.name })
      .from(catalogSection)
      .orderBy(asc(catalogSection.sortOrder));
    expect(
      brand
        .filter(({ id }) => id !== 'local')
        .map((section) => section.name['zh-TW']),
    ).toEqual(['主餐', '甜點', '咖啡']);
    expect(await db.select().from(auditLog)).toHaveLength(2);
  });

  it('群組與選項以「群組=選項」比對，留白的欄位不改', async () => {
    await run(
      'modifier-groups',
      csv(
        `${columns('displayName')},minSelectionCount,maxSelectionCount`,
        `${texts('杯型')},1,1`,
        `${texts('加料')},,`,
      ),
    );
    const header = `group,${columns('displayName')},priceAdjustment,cupSize`;
    await run(
      'modifiers',
      csv(header, `杯型,${texts('大杯')},20,16oz`, `加料,${texts('大杯')},10,`),
    );
    const { rows } = await run(
      'modifiers',
      csv(header, `杯型,${texts('大杯')},25,`),
    );

    expect(rows).toEqual([
      { row: 2, action: 'update', errors: [], name: '杯型=大杯' },
    ]);
    expect(await catalog.modifierGroup('size')).toMatchObject({
      minSelectionCount: 1,
      maxSelectionCount: 1,
    });
    expect(await catalog.allModifiers()).toHaveLength(2);
    expect(await catalog.modifiers('size')).toMatchObject([
      { priceAdjustment: '25.00', cupSize: '16oz' },
    ]);
    expect(push).toHaveBeenLastCalledWith({ modifierGroupIds: ['size'] });
  });

  it('更新品項時整組取代選項群組，並回報移除的群組與稽核', async () => {
    const header = `section,${columns('name')},suggestedPrice,modifierGroups`;
    await run('items', csv(header, `咖啡,${texts('拿鐵')},120,"杯型\n加料"`));
    await db.delete(auditLog);

    const keep = await run('items', csv(header, `,${texts('拿鐵')},,`), true);
    expect(keep.rows).toEqual([
      { row: 2, action: 'update', errors: [], name: '拿鐵' },
    ]);

    const { rows } = await run('items', csv(header, `,${texts('拿鐵')},,加料`));
    expect(rows).toEqual([
      {
        row: 2,
        action: 'update',
        errors: [],
        name: '拿鐵',
        removedModifierGroups: ['杯型'],
      },
    ]);
    expect(await items()).toMatchObject([
      {
        catalogSectionId: 'coffee',
        suggestedPrice: '120.00',
        modifierGroupIds: ['extra'],
      },
    ]);
    expect(
      (await db.select().from(auditLog)).map(
        ({ actorId, organizationId, resource, changes }) => ({
          actorId,
          organizationId,
          resource,
          columns: Object.keys(changes ?? {}).sort(),
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        {
          actorId: 'amy',
          organizationId: null,
          resource: 'catalogItem',
          columns: ['catalogItemId', 'catalogModifierGroupId', 'sortOrder'],
        },
      ]),
    );
  });

  it('找不到或同名的分類與群組、重複與未知欄位都算錯誤，整個檔案都不寫入', async () => {
    await db.insert(catalogModifierGroup).values([
      { id: 'milk', displayName: name('奶類'), sortOrder: 2 },
      { id: 'milk-2', displayName: name('奶類'), sortOrder: 3 },
    ]);
    const file = csv(
      `section,${columns('name')},modifierGroups`,
      `咖啡,${texts('拿鐵')},加料`,
      `本店限定,${texts('摩卡')},"冰塊\n奶類"`,
      `,${texts('美式')},`,
      `咖啡,${texts('拿鐵')},`,
    );
    const { rows } = await run('items', file, true);

    expect(
      rows.map(({ errors }) =>
        errors.map(({ code, column }) => `${column}:${code}`),
      ),
    ).toEqual([
      [],
      [
        'section:importCatalogSectionNotFound',
        'modifierGroups:importModifierGroupNotFound',
        'modifierGroups:importModifierGroupAmbiguous',
      ],
      ['section:importValueInvalid'],
      ['name.zh-TW:importNameDuplicated'],
    ]);
    await expect(run('items', file)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'importRowsInvalid' }),
    });
    expect(await items()).toEqual([]);
    expect(
      (
        await run(
          'modifiers',
          csv(
            `group,${columns('displayName')},customerProvidedCup`,
            `杯型,${texts('自備杯')},true`,
          ),
          true,
        )
      ).rows,
    ).toMatchObject([
      { action: 'error', errors: [{ column: 'customerProvidedCup' }] },
    ]);
  });

  it('目錄規則擋下的列回報該列錯誤，其他列照常檢查', async () => {
    const { rows } = await run(
      'modifiers',
      csv(
        `group,${columns('displayName')},spiceLevel`,
        `加料,${texts('小辣')},LittleSpicy`,
        `加料,${texts('微辣')},LittleSpicy`,
        `加料,${texts('大辣')},ExtraSpicy`,
      ),
      true,
    );

    expect(rows.map(({ action }) => action)).toEqual([
      'error',
      'create',
      'create',
    ]);
    expect(rows[0]?.errors).toMatchObject([
      { code: 'catalogModifierSpiceLevelTaken' },
    ]);
    expect(await db.select().from(catalogModifier)).toEqual([]);
  });

  it('同名但屬於門市獨家的品項不會被更新', async () => {
    await db.insert(catalogItem).values({
      id: 'local-latte',
      ownerOrganizationId: ORG,
      catalogSectionId: 'local',
      name: name('拿鐵'),
    });
    const { rows } = await run(
      'items',
      csv(`section,${columns('name')}`, `咖啡,${texts('拿鐵')}`),
    );

    expect(rows).toMatchObject([{ action: 'create' }]);
    expect(await items()).toHaveLength(2);
  });
});
