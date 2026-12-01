import { PGlite } from '@electric-sql/pglite';
import { plainToInstance } from 'class-transformer';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { memberTier } from '../db/schema/member-tiers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { UpdateMemberTierDto } from './dto/update-member-tier.dto.js';
import { MemberTiersService } from './member-tiers.service.js';

describe('MemberTiersService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: MemberTiersService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new MemberTiersService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate member_tier, deleted_record');
    await db.insert(memberTier).values([
      { id: 'gold', name: { 'zh-TW': '金級' }, threshold: '10000' },
      { id: 'bronze', name: { 'zh-TW': '銅級' }, threshold: '0' },
      { id: 'silver', name: { 'zh-TW': '銀級' }, threshold: '3000' },
    ]);
  });

  const tierIds = async () => (await service.findAll()).map(({ id }) => id);

  it('migration 預設銅、銀、金三級，五語名稱齊全', async () => {
    const fresh = createPGlite();
    const freshDb = drizzle(fresh, { schema });
    await migrate(freshDb, { migrationsFolder: './drizzle' });

    const tiers = await new MemberTiersService(
      freshDb as unknown as DrizzleDB,
    ).findAll();
    await fresh.close();

    expect(tiers.map(({ name, threshold }) => [name.en, threshold])).toEqual([
      ['Bronze', '0.00'],
      ['Silver', '3000.00'],
      ['Gold', '10000.00'],
    ]);
    for (const { name } of tiers)
      expect(Object.keys(name).sort()).toEqual([
        'en',
        'ja',
        'ko',
        'zh-CN',
        'zh-TW',
      ]);
  }, 60_000);

  it('列表依門檻由低到高排序', async () => {
    expect(await tierIds()).toEqual(['bronze', 'silver', 'gold']);
  });

  it('建立後依門檻排進列表', async () => {
    const created = await service.create({
      name: { 'zh-TW': '白金級' },
      threshold: 5000.5,
    });

    expect(created).toMatchObject({
      id: expect.any(String),
      name: { 'zh-TW': '白金級' },
      threshold: '5000.50',
    });
    expect(await tierIds()).toEqual(['bronze', 'silver', created.id, 'gold']);
  });

  it('門檻與既有等級相同時回 409', async () => {
    await expect(
      service.create({ name: { 'zh-TW': '重複' }, threshold: 3000 }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'memberTierThresholdTaken' },
    });
    await expect(
      service.update('gold', { threshold: 3000 }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'memberTierThresholdTaken' },
    });
  });

  it('只更新送來的欄位', async () => {
    await expect(
      service.update('silver', { threshold: 2500 }),
    ).resolves.toMatchObject({
      id: 'silver',
      name: { 'zh-TW': '銀級' },
      threshold: '2500.00',
    });
    await expect(
      service.update('silver', { name: { 'zh-TW': '銀' } }),
    ).resolves.toMatchObject({ name: { 'zh-TW': '銀' }, threshold: '2500.00' });
  });

  it('空的更新不寫入，回傳現有資料；找不到時回 404', async () => {
    const empty = plainToInstance(UpdateMemberTierDto, {});

    await expect(service.update('gold', empty)).resolves.toMatchObject({
      id: 'gold',
      threshold: '10000.00',
    });
    await expect(service.update('missing', empty)).rejects.toMatchObject({
      status: 404,
      response: { code: 'memberTierNotFound' },
    });
    await expect(
      service.update('missing', { threshold: 1 }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('刪除後不再列出，並留下 deleted_record；找不到時回 404', async () => {
    await service.remove('silver');

    expect(await tierIds()).toEqual(['bronze', 'gold']);
    const { rows } = await client.query<{ count: number }>(
      `select count(*)::int as count from deleted_record where table_name = 'member_tier' and record_id = 'silver'`,
    );
    expect(rows[0].count).toBe(1);
    await expect(service.remove('silver')).rejects.toMatchObject({
      status: 404,
      response: { code: 'memberTierNotFound' },
    });
  });

  it('門檻 0 的基礎等級不能刪除或調高門檻，但可以改名', async () => {
    const baseRequired = {
      status: 409,
      response: { code: 'memberTierBaseRequired' },
    };

    await expect(service.remove('bronze')).rejects.toMatchObject(baseRequired);
    await expect(
      service.update('bronze', { threshold: 100 }),
    ).rejects.toMatchObject(baseRequired);
    await expect(
      service.update('bronze', { name: { 'zh-TW': '新手' }, threshold: 0 }),
    ).resolves.toMatchObject({ name: { 'zh-TW': '新手' }, threshold: '0.00' });
    expect(await tierIds()).toEqual(['bronze', 'silver', 'gold']);
  });

  it('其他等級不能改成門檻 0；不存在的等級刪除或改門檻回 404', async () => {
    await expect(
      service.update('silver', { threshold: 0 }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'memberTierThresholdTaken' },
    });
    await expect(service.remove('missing')).rejects.toMatchObject({
      status: 404,
      response: { code: 'memberTierNotFound' },
    });
    await expect(
      service.update('missing', { threshold: 0 }),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'memberTierNotFound' },
    });
  });
});
