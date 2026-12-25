import { BadRequestException, ConflictException } from '@nestjs/common';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { businessDayOf } from '../inventory/offer-daily-limit.js';

import {
  CHECKLIST_RUN_EXPORT_MAX_ROWS,
  ChecklistRunsService,
} from './checklist-runs.service.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';

const defaultBusinessDay = businessDayOf(openingCalendar(null, []));

const amy = { id: 'amy', name: 'Amy', email: 'amy@example.com' };
const temperature = {
  label: '冷藏庫溫度',
  type: 'number' as const,
  unit: '°C',
  minValue: 0,
  maxValue: 7,
};

describe('ChecklistRunsService', () => {
  let client: PGlite;
  let templates: ChecklistTemplatesService;
  let service: ChecklistRunsService;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    templates = new ChecklistTemplatesService(db as unknown as DrizzleDB);
    service = new ChecklistRunsService(db as unknown as DrizzleDB, templates);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('cafe', 'Cafe', 'cafe', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, email, first_name) values
        ('amy', 'Amy', 'amy@example.com', 'Amy'),
        ('bob', 'Bob', 'bob@example.com', 'Bob')
        on conflict (id) do nothing;
      insert into checklist_setting (organization_id, default_templates_created_at) values
        ('biru', now()), ('cafe', now());
    `);
  });

  const createTemplate = () =>
    templates.create('biru', {
      name: '開店',
      timing: 'opening',
      items: [{ label: '開燈', type: 'check' }, temperature],
    });

  const runCount = async () =>
    (
      await client.query<{ count: number }>(
        'select count(*)::int as count from checklist_run',
      )
    ).rows[0].count;

  it('第一次讀取時只建立一次兩份預設範本，刪光後也不會重建', async () => {
    await client.exec('truncate checklist_setting');

    await Promise.all([
      service.today('biru'),
      service.today('biru'),
      templates.findAllWithDefaults('biru'),
    ]);

    const created = await templates.findAll('biru');
    expect(created.map(({ name, timing }) => [name, timing])).toEqual([
      ['開店', 'opening'],
      ['打烊', 'closing'],
    ]);

    for (const { id } of created) await templates.remove('biru', id);
    await expect(service.today('biru')).resolves.toEqual([]);
    await expect(templates.findAll('cafe')).resolves.toEqual([]);
  });

  it('預設的炸油總極性化合物達 25% 時必須填處置說明', async () => {
    await client.exec('truncate checklist_setting');
    const templateList = await templates.findAllWithDefaults('biru');
    const closing = templateList.find(({ timing }) => timing === 'closing')!;
    const oil = closing.items.find(({ unit }) => unit === '%')!;
    const fill = (value: number, actionNote?: string) =>
      service
        .fill('biru', closing.id, oil.id, { value, actionNote }, amy)
        .then(({ items }) => items.find(({ id }) => id === oil.id));

    await expect(fill(24.9)).resolves.toMatchObject({ outOfRange: false });
    await expect(fill(25)).rejects.toMatchObject({
      response: { code: 'checklistActionNoteRequired' },
    });
    await expect(fill(25, '已整鍋換新油')).resolves.toMatchObject({
      outOfRange: true,
      actionNote: '已整鍋換新油',
    });
  });

  it('先自行新增範本的門市之後不會被加上預設範本', async () => {
    await client.exec('truncate checklist_setting');
    const template = await createTemplate();

    await expect(service.today('biru')).resolves.toMatchObject([
      { templateId: template.id },
    ]);
  });

  it('停業門市不建立預設範本，也不能填寫', async () => {
    const template = await createTemplate();
    await client.exec(`
      truncate checklist_setting;
      update organization set closed_at = now();
    `);

    await expect(templates.findAllWithDefaults('cafe')).resolves.toEqual([]);
    await expect(
      service.fill(
        'biru',
        template.id,
        template.items[0].id,
        { checked: true },
        amy,
      ),
    ).rejects.toMatchObject({ response: { code: 'organizationReadOnly' } });
    await expect(runCount()).resolves.toBe(0);
    const { rows } = await client.query('select * from checklist_setting');
    expect(rows).toEqual([]);
  });

  it('尚未開始的範本以範本現況呈現，停用的不列出', async () => {
    const template = await createTemplate();
    await templates.create('biru', {
      name: '打烊',
      timing: 'closing',
      enabled: false,
      items: [],
    });

    await expect(service.today('biru')).resolves.toEqual([
      {
        id: null,
        templateId: template.id,
        businessDate: defaultBusinessDay.of(Date.now()),
        name: '開店',
        timing: 'opening',
        startedAt: null,
        completedAt: null,
        filledCount: 0,
        items: [
          expect.objectContaining({ label: '開燈', checked: null }),
          expect.objectContaining({ ...temperature, value: null }),
        ],
      },
    ]);
  });

  it('沒有營業時間的門市，營業日從台灣時間 04:00 起算，午夜後填的仍算前一天', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const template = await createTemplate();
      const fillAt = async (time: string) => {
        vi.setSystemTime(new Date(time));
        return (
          await service.fill(
            'biru',
            template.id,
            template.items[0].id,
            { checked: true },
            amy,
          )
        ).businessDate;
      };
      await expect(fillAt('2026-11-16T19:59:59Z')).resolves.toBe('2026-11-16');
      await expect(fillAt('2026-11-16T20:00:00Z')).resolves.toBe('2026-11-17');
    } finally {
      vi.useRealTimers();
    }
  });

  it('有營業時間的門市，營業日從打烊到開店的中點起算', async () => {
    await client.query(
      `update organization set opening_hours = 'Mo-Su 07:00-22:00' where id = 'biru'`,
    );
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const template = await createTemplate();
      const fillAt = async (time: string) => {
        vi.setSystemTime(new Date(time));
        return (
          await service.fill(
            'biru',
            template.id,
            template.items[0].id,
            { checked: true },
            amy,
          )
        ).businessDate;
      };
      await expect(fillAt('2026-11-16T18:29:59Z')).resolves.toBe('2026-11-16');
      await expect(fillAt('2026-11-16T18:30:00Z')).resolves.toBe('2026-11-17');
    } finally {
      vi.useRealTimers();
    }
  });

  it('畫面上的營業日已過時回 409 且不寫入，與今天相同才寫入', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-16T20:30:00Z'));
    try {
      const template = await createTemplate();
      const light = template.items[0];

      const error = await service
        .fill(
          'biru',
          template.id,
          light.id,
          { checked: false, businessDate: '2026-11-16' },
          amy,
        )
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'checklistBusinessDateChanged',
      });
      await expect(runCount()).resolves.toBe(0);

      const run = await service.fill(
        'biru',
        template.id,
        light.id,
        { checked: true, businessDate: '2026-11-17' },
        amy,
      );
      expect(run.businessDate).toBe('2026-11-17');
      expect(run.items[0]).toMatchObject({ checked: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('填寫建立當日紀錄並記下填寫人，全部填完才算完成，取消勾選後回到未完成', async () => {
    const template = await createTemplate();
    const [light, fridge] = template.items;

    const started = await service.fill(
      'biru',
      template.id,
      light.id,
      { checked: true },
      amy,
    );
    expect(started).toMatchObject({
      id: expect.any(String),
      completedAt: null,
      filledCount: 1,
      items: [
        {
          checked: true,
          filledByName: 'Amy',
          filledByEmail: 'amy@example.com',
          filledAt: expect.any(Date),
        },
        { value: null, filledByName: null, filledByEmail: null },
      ],
    });

    const completed = await service.fill(
      'biru',
      template.id,
      fridge.id,
      { value: 4.5 },
      amy,
    );
    expect(completed).toMatchObject({
      id: started.id,
      completedAt: expect.any(Date),
      filledCount: 2,
      items: [{ checked: true }, { value: 4.5, outOfRange: false }],
    });

    const reopened = await service.fill(
      'biru',
      template.id,
      light.id,
      { checked: false },
      amy,
    );
    expect(reopened).toMatchObject({
      id: started.id,
      completedAt: null,
      filledCount: 1,
      items: [{ checked: false }, { value: 4.5 }],
    });
    await expect(runCount()).resolves.toBe(1);
    const { rows } = await client.query(
      'select filled_by from checklist_run_item',
    );
    expect(rows).toEqual([{ filled_by: 'amy' }, { filled_by: 'amy' }]);
  });

  it('過期畫面重送同一個勾選狀態時，保留原本的填寫人與時間；狀態改變才換人', async () => {
    const template = await createTemplate();
    const [light] = template.items;
    const check = (checked: boolean, user: typeof amy) =>
      service
        .fill('biru', template.id, light.id, { checked }, user)
        .then(({ items }) => items[0]);
    const bob = { id: 'bob', name: 'Bob', email: 'bob@example.com' };

    const first = await check(true, amy);
    await expect(check(true, bob)).resolves.toEqual(first);
    await expect(check(false, bob)).resolves.toMatchObject({
      checked: false,
      filledByName: 'Bob',
    });
  });

  it('超出範圍時必須填處置說明，否則不寫入；邊界值不算超出', async () => {
    const template = await createTemplate();
    const fridge = template.items[1];

    const error = await service
      .fill('biru', template.id, fridge.id, { value: 7.5 }, amy)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({
      code: 'checklistActionNoteRequired',
    });
    await expect(runCount()).resolves.toBe(0);

    const noted = await service.fill(
      'biru',
      template.id,
      fridge.id,
      { value: -1, actionNote: '已調整溫控並移出食材' },
      amy,
    );
    expect(noted.items[1]).toMatchObject({
      value: -1,
      outOfRange: true,
      actionNote: '已調整溫控並移出食材',
    });

    const edge = await service.fill(
      'biru',
      template.id,
      fridge.id,
      { value: 7 },
      amy,
    );
    expect(edge.items[1]).toMatchObject({
      value: 7,
      outOfRange: false,
      actionNote: null,
    });
  });

  it('數值項目在畫面讀取後已被別人填寫時回 409，不蓋掉原本的數值與處置說明', async () => {
    const template = await createTemplate();
    const fridge = template.items[1];
    const fillFridge = (
      dto: Parameters<ChecklistRunsService['fill']>[3],
      user = amy,
    ) => service.fill('biru', template.id, fridge.id, dto, user);
    const bob = { id: 'bob', name: 'Bob', email: 'bob@example.com' };

    const first = await fillFridge({
      value: 12,
      actionNote: '已移出食材',
      previousFilledAt: null,
    });
    await expect(
      fillFridge({ value: 5, previousFilledAt: null }, bob),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'checklistItemAlreadyFilled' },
    });
    const [unchanged] = await service.today('biru');
    expect(unchanged.items[1]).toMatchObject({
      value: 12,
      outOfRange: true,
      actionNote: '已移出食材',
      filledByName: 'Amy',
    });

    const corrected = await fillFridge(
      {
        value: 5,
        previousFilledAt: first.items[1].filledAt!.toISOString(),
      },
      bob,
    );
    expect(corrected.items[1]).toMatchObject({ value: 5, filledByName: 'Bob' });
  });

  it('勾選項目不看 previousFilledAt', async () => {
    const template = await createTemplate();
    const fillDoor = (checked: boolean) =>
      service.fill(
        'biru',
        template.id,
        template.items[0].id,
        { checked, previousFilledAt: null },
        amy,
      );

    await fillDoor(true);
    const undone = await fillDoor(false);
    expect(undone.items[0].checked).toBe(false);
  });

  it.each([
    [0, { value: 1 }],
    [0, {}],
    [1, { checked: true }],
    [1, { value: 3, checked: true }],
  ])('項目 %i 送 %j 時回 400', async (index, dto) => {
    const template = await createTemplate();

    await expect(
      service.fill('biru', template.id, template.items[index].id, dto, amy),
    ).rejects.toMatchObject({
      response: { code: 'checklistItemValueRequired' },
    });
  });

  it('開始後修改範本，填寫與今天的清單都以當日快照為準', async () => {
    const template = await createTemplate();
    const [light, fridge] = template.items;
    await service.fill('biru', template.id, light.id, { checked: true }, amy);

    const edited = await templates.update('biru', template.id, {
      name: '早班',
      items: [{ ...temperature, id: fridge.id, maxValue: 5 }, temperature],
    });

    await expect(
      service.fill('biru', template.id, edited.items[1].id, { value: 3 }, amy),
    ).rejects.toMatchObject({ response: { code: 'checklistItemNotFound' } });

    const run = await service.fill(
      'biru',
      template.id,
      fridge.id,
      { value: 6 },
      amy,
    );
    expect(run).toMatchObject({
      name: '開店',
      completedAt: expect.any(Date),
      filledCount: 2,
      items: [
        { id: light.id, checked: true },
        { id: fridge.id, maxValue: 7, value: 6, outOfRange: false },
      ],
    });
    await expect(service.today('biru')).resolves.toEqual([run]);
  });

  it('停用、別店或不存在的範本回 404', async () => {
    const template = await createTemplate();
    const other = await templates.create('cafe', {
      name: '開店',
      timing: 'opening',
      items: [{ label: '開燈', type: 'check' }],
    });
    await templates.update('biru', template.id, { enabled: false });

    for (const [templateId, itemId] of [
      [template.id, template.items[0].id],
      [other.id, other.items[0].id],
      [crypto.randomUUID(), template.items[0].id],
    ])
      await expect(
        service.fill('biru', templateId, itemId, { checked: true }, amy),
      ).rejects.toMatchObject({
        response: { code: 'checklistTemplateNotFound' },
      });
    await expect(runCount()).resolves.toBe(0);
  });

  it('同時填寫同一份檢查表只建立一筆當日紀錄', async () => {
    const template = await createTemplate();
    const [light, fridge] = template.items;

    await Promise.all([
      service.fill('biru', template.id, light.id, { checked: true }, amy),
      service.fill('biru', template.id, fridge.id, { value: 3 }, amy),
    ]);

    await expect(runCount()).resolves.toBe(1);
    const [today] = await service.today('biru');
    expect(today.completedAt).toEqual(expect.any(Date));
  });

  it('歷史紀錄依營業日新到舊，可依日期區間與範本篩選並分頁，只看自己門市', async () => {
    const template = await createTemplate();
    const other = await templates.create('biru', {
      name: '打烊',
      timing: 'closing',
      items: [],
    });
    await client.query(
      `insert into checklist_run (id, organization_id, template_id, business_date, template_snapshot) values
        ('r1', 'biru', $1, '2026-11-01', '{"name":"開店","timing":"opening","items":[]}'),
        ('r2', 'biru', $1, '2026-11-02', '{"name":"開店","timing":"opening","items":[]}'),
        ('r3', 'biru', $2, '2026-11-02', '{"name":"打烊","timing":"closing","items":[]}'),
        ('r4', 'biru', $1, '2026-11-03', '{"name":"開店","timing":"opening","items":[]}'),
        ('r5', 'cafe', null, '2026-11-02', '{"name":"開店","timing":"opening","items":[]}')`,
      [template.id, other.id],
    );
    const ids = async (query: Parameters<typeof service.findRuns>[1]) => {
      const { data, total } = await service.findRuns('biru', query);
      return { ids: data.map(({ id }) => id), total };
    };

    await expect(ids({})).resolves.toMatchObject({ total: 4 });
    await expect(
      ids({ from: '2026-11-02', to: '2026-11-03', templateId: template.id }),
    ).resolves.toEqual({ ids: ['r4', 'r2'], total: 2 });
    await expect(ids({ limit: 2, offset: 1 })).resolves.toEqual({
      ids: ['r3', 'r2'],
      total: 4,
    });
    const pages = await Promise.all(
      [0, 1, 2, 3].map((offset) => ids({ limit: 1, offset })),
    );
    expect(pages.flatMap(({ ids }) => ids)).toEqual(['r4', 'r3', 'r2', 'r1']);
    await expect(ids({ to: '2026-11-01' })).resolves.toEqual({
      ids: ['r1'],
      total: 1,
    });
  });

  it('歷史紀錄可依是否完成與是否有項目超出範圍篩選', async () => {
    const snapshot = '{"name":"開店","timing":"opening","items":[]}';
    await client.query(
      `insert into checklist_run (id, organization_id, business_date, template_snapshot, completed_at) values
        ('r1', 'biru', '2026-11-01', $1, '2026-11-01T02:00:00Z'),
        ('r2', 'biru', '2026-11-02', $1, null),
        ('r3', 'biru', '2026-11-03', $1, '2026-11-03T02:00:00Z'),
        ('r4', 'cafe', '2026-11-03', $1, null)`,
      [snapshot],
    );
    await client.exec(`
      insert into checklist_run_item (id, run_id, item_id, item_snapshot, checked, value, out_of_range, filled_by_name) values
        ('i1', 'r1', 'fridge', '{}', null, 9, true, 'Amy'),
        ('i2', 'r1', 'freezer', '{}', null, -20, false, 'Amy'),
        ('i3', 'r2', 'fridge', '{}', null, 4, false, 'Amy'),
        ('i4', 'r4', 'fridge', '{}', null, 9, true, 'Amy');
    `);
    const ids = async (query: Parameters<typeof service.findRuns>[1]) => {
      const { data, total } = await service.findRuns('biru', query);
      return { ids: data.map(({ id }) => id), total };
    };

    await expect(ids({ completed: true })).resolves.toEqual({
      ids: ['r3', 'r1'],
      total: 2,
    });
    await expect(ids({ completed: false })).resolves.toEqual({
      ids: ['r2'],
      total: 1,
    });
    await expect(ids({ outOfRange: true })).resolves.toEqual({
      ids: ['r1'],
      total: 1,
    });
    await expect(ids({ outOfRange: false })).resolves.toEqual({
      ids: ['r3', 'r2'],
      total: 2,
    });
    await expect(ids({ completed: true, outOfRange: false })).resolves.toEqual({
      ids: ['r3'],
      total: 1,
    });
  });

  it('歷史紀錄的每一份只帶出自己那天填寫的項目', async () => {
    const snapshot = JSON.stringify({
      name: '開店',
      timing: 'opening',
      items: [
        { id: 'light', label: '開燈', type: 'check' },
        { id: 'fridge', ...temperature },
      ],
    });
    await client.query(
      `insert into checklist_run (id, organization_id, business_date, template_snapshot) values
        ('r1', 'biru', '2026-11-01', $1), ('r2', 'biru', '2026-11-02', $1)`,
      [snapshot],
    );
    await client.exec(`
      insert into checklist_run_item (id, run_id, item_id, item_snapshot, checked, value, out_of_range, action_note, filled_by_name, filled_by_email) values
        ('i1', 'r1', 'light', '{}', true, null, false, null, 'Amy', 'amy@example.com'),
        ('i2', 'r2', 'fridge', '{}', null, 9, true, '移到備用冰箱', 'Amy', 'amy@example.com');
    `);

    const { data } = await service.findRuns('biru', {});

    expect(data.map(({ id, items }) => ({ id, items }))).toMatchObject([
      {
        id: 'r2',
        items: [
          {
            id: 'light',
            checked: null,
            filledByName: null,
            filledByEmail: null,
          },
          {
            id: 'fridge',
            value: 9,
            outOfRange: true,
            actionNote: '移到備用冰箱',
          },
        ],
      },
      {
        id: 'r1',
        items: [
          {
            id: 'light',
            checked: true,
            filledByName: 'Amy',
            filledByEmail: 'amy@example.com',
          },
          { id: 'fridge', value: null, outOfRange: false },
        ],
      },
    ]);
  });

  it('匯出套用與歷史紀錄相同的篩選，但不分頁', async () => {
    await client.exec(`
      insert into checklist_run (id, organization_id, business_date, template_snapshot, completed_at)
        select 'r' || n, 'biru', date '2026-11-01' + n, '{"name":"開店","timing":"opening","items":[{"id":"light","label":"開燈","type":"check"}]}', case when n > 1 then now() end
        from generate_series(1, 12) as n;
      insert into checklist_run (id, organization_id, business_date, template_snapshot, completed_at) values
        ('other', 'cafe', '2026-11-05', '{"name":"開店","timing":"opening","items":[]}', now());
    `);
    const query = { from: '2026-11-02', completed: true };

    const runs = await service.exportRuns('biru', query);

    expect(runs).toHaveLength(11);
    expect(runs).toEqual(
      (await service.findRuns('biru', { ...query, limit: 100 })).data,
    );
    await expect(
      service.exportRuns('biru', { from: '2027-01-01' }),
    ).resolves.toEqual([]);
  });

  it('匯出的檢查項目數超過上限時回 400，剛好等於上限時可以匯出', async () => {
    const runs = CHECKLIST_RUN_EXPORT_MAX_ROWS / 50;
    await client.exec(`
      insert into checklist_run (id, organization_id, business_date, template_snapshot)
        select 'r' || n, 'biru', date '2026-01-01' + n, jsonb_build_object('name', '開店', 'timing', 'opening', 'items',
          (select jsonb_agg(jsonb_build_object('id', i::text, 'label', '開燈', 'type', 'check')) from generate_series(1, 50) as i))
        from generate_series(1, ${runs}) as n;
    `);
    await expect(service.exportRuns('biru', {})).resolves.toHaveLength(runs);

    await client.exec(`
      insert into checklist_run (id, organization_id, business_date, template_snapshot) values
        ('extra', 'biru', '2026-01-01', '{"name":"開店","timing":"opening","items":[{"id":"light","label":"開燈","type":"check"}]}');
    `);
    await expect(service.exportRuns('biru', {})).rejects.toMatchObject({
      status: 400,
      response: { code: 'checklistExportTooLarge' },
    });
  });
});
