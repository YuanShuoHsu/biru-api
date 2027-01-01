import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { FakeImageStorageService } from '../../test/fake-image-storage.js';
import { createPGlite } from '../../test/pglite.js';
import { isCompleteLocalizedText } from '../common/utils/localized-text.js';
import * as schema from '../db/schema/index.js';
import { menu } from '../db/schema/menus.js';
import { organization, organizationWifi } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { RecipesService } from '../inventory/recipes.service.js';

import { DiningRulesService } from './dining-rules.service.js';
import { MenusService } from './menus.service.js';

const localized = (text: string) => ({
  en: text,
  ja: text,
  ko: text,
  'zh-CN': text,
  'zh-TW': text,
});

describe('DiningRulesService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: DiningRulesService;
  let menusService: MenusService;
  const emit = vi.fn();

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new DiningRulesService(
      db as unknown as DrizzleDB,
      { emit } as unknown as EventEmitter2,
    );
    menusService = new MenusService(
      db as unknown as DrizzleDB,
      {} as unknown as RecipesService,
      new FakeImageStorageService(),
    );
    for (const id of ['follows', 'own'])
      await client.query(
        `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, $1, $1, now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
        [id],
      );
    await db.insert(menu).values([
      { id: 'follows', organizationId: 'follows', name: localized('甲店') },
      {
        id: 'own',
        organizationId: 'own',
        name: localized('乙店須知'),
        description: localized('・乙店自己的規定'),
      },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    emit.mockClear();
  });

  it('migration 帶入五種語言的用餐須知', async () => {
    const { description, name } = await service.find();

    expect(isCompleteLocalizedText(name)).toBe(true);
    expect(isCompleteLocalizedText(description)).toBe(true);
  });

  it('沒有自己寫的門市跟著品牌改，自己寫的不變，也只通知跟著品牌的門市', async () => {
    await service.update({
      name: localized('品牌須知'),
      description: localized('・品牌的規定'),
    });

    await expect(menusService.menu({ id: 'follows' })).resolves.toMatchObject({
      diningRules: {
        followsBrand: true,
        name: localized('品牌須知'),
        description: localized('・品牌的規定'),
      },
    });
    await expect(menusService.menu({ id: 'own' })).resolves.toMatchObject({
      diningRules: {
        followsBrand: false,
        name: localized('乙店須知'),
        description: localized('・乙店自己的規定'),
      },
    });
    expect(emit.mock.calls).toEqual([
      ['menu.updated', { organizationId: 'follows' }],
    ]);
  });

  it('門市另外加的規定接在品牌的後面，品牌之後改了也留著', async () => {
    await menusService.updateMenu({
      where: { id: 'follows' },
      data: { extraDiningRules: localized('・二樓不能帶寵物') },
    });
    await service.update({ description: localized('・品牌改過的規定') });

    const found = await menusService.menu({ id: 'follows' });
    expect(found?.diningRules).toMatchObject({
      followsBrand: true,
      description: {
        'zh-TW': '・品牌改過的規定\n\n【本店規定】\n・二樓不能帶寵物',
        en: '・品牌改過的規定\n\n【At This Store】\n・二樓不能帶寵物',
      },
    });
  });

  it('品牌內容提到 Wi-Fi 的標籤與規定，只顯示在有設定 Wi-Fi 的門市', async () => {
    await menusService.updateMenu({
      where: { id: 'follows' },
      data: { extraDiningRules: null },
    });
    await service.update({
      description: {
        ...localized('#Wi-Fi #插座\n\n・提供 Wi-Fi\n・每個座位都有插座'),
        ko: '#와이파이 #콘센트\n\n・Wi-Fi를 이용하실 수 있습니다\n・모든 좌석에 콘센트가 있습니다',
      },
    });

    const withoutWifi = await menusService.menu({ id: 'follows' });
    expect(withoutWifi?.diningRules).toMatchObject({
      hidesWifi: true,
      description: {
        'zh-TW': '#插座\n\n・每個座位都有插座',
        ko: '#콘센트\n\n・모든 좌석에 콘센트가 있습니다',
      },
    });

    await db
      .insert(organizationWifi)
      .values({ organizationId: 'follows', ssid: 'Biru', password: '' });
    const withWifi = await menusService.menu({ id: 'follows' });
    expect(withWifi?.diningRules).toMatchObject({
      hidesWifi: false,
      description: {
        'zh-TW': '#Wi-Fi #插座\n\n・提供 Wi-Fi\n・每個座位都有插座',
      },
    });
  });

  it('品牌內容提到貓速通的規定，只顯示在有貓速通的門市', async () => {
    await db.update(menu).set({ extraDiningRules: null });
    await service.update({
      description: {
        en: '・Scan the in-store QR code\n・For Meow-thru, scan the QR code in the drive-thru lane',
        ja: '・店内の QR コード\n・ニャンスルーはレーンの QR コード',
        ko: '・매장 QR 코드\n・냥스루는 차로의 QR 코드',
        'zh-CN': '・扫描店内二维码\n・猫速通请扫描车道二维码',
        'zh-TW': '・掃描店內 QR code\n・貓速通請掃描車道 QR code',
      },
    });

    const without = await menusService.menu({ id: 'follows' });
    expect(without?.diningRules).toMatchObject({
      description: {
        en: '・Scan the in-store QR code',
        ja: '・店内の QR コード',
        ko: '・매장 QR 코드',
        'zh-CN': '・扫描店内二维码',
        'zh-TW': '・掃描店內 QR code',
      },
    });

    await db
      .update(organization)
      .set({ driveThruEnabled: true })
      .where(eq(organization.id, 'follows'));
    const withDriveThru = await menusService.menu({ id: 'follows' });
    expect(withDriveThru?.diningRules).toMatchObject({
      description: {
        'zh-TW': '・掃描店內 QR code\n・貓速通請掃描車道 QR code',
      },
    });
  });

  it('門市清掉自己的內容就改回用品牌的', async () => {
    const updated = await menusService.updateMenu({
      where: { id: 'own' },
      data: { description: null },
    });

    expect(updated.diningRules.followsBrand).toBe(true);
    await db
      .update(menu)
      .set({ description: localized('・乙店自己的規定') })
      .where(eq(menu.id, 'own'));
  });
});
