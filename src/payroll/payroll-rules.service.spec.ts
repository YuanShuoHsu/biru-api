import { Logger } from '@nestjs/common';

import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { PayrollRulesService } from './payroll-rules.service.js';
import { taiwan2026 } from './taiwan-rules.fixture.js';

const seed = {
  id: 'seed',
  jurisdiction: 'TW',
  effectiveFrom: '2026-01',
  ruleVersion: 'TW-2026-01',
  rules: taiwan2026,
  origin: 'seed',
  sources: [{ label: '官方公告', url: 'https://example.test' }],
  ratesCarriedFrom: null,
  fetchedAt: null,
  checkedAt: null as Date | null,
  unconfirmed: [] as string[],
  createdAt: new Date(),
};

function setup(rows: unknown[][]) {
  const select = vi.fn(() => {
    const promise = Promise.resolve(rows.shift() ?? []);
    const query: Record<string, unknown> = { then: promise.then.bind(promise) };
    for (const method of ['from', 'where', 'orderBy', 'limit', 'for'])
      query[method] = () => query;
    return query;
  });
  const onConflictDoUpdate = vi.fn(() => Promise.resolve());
  const inserted: unknown[] = [];
  const insert = vi.fn(() => ({
    values: (values: unknown) => {
      inserted.push(values);
      return { onConflictDoUpdate };
    },
  }));
  const deleteRows = vi.fn(() => ({ where: () => Promise.resolve() }));
  const execute = vi.fn(() => Promise.resolve());
  const updates: Record<string, unknown>[] = [];
  const update = vi.fn(() => ({
    set: (values: Record<string, unknown>) => {
      updates.push(values);
      const where = () => ({
        then: (resolve: (value: unknown) => unknown) => resolve(undefined),
        returning: () => Promise.resolve([values]),
      });
      return { where };
    },
  }));
  const db = {
    select,
    insert,
    update,
    delete: deleteRows,
    execute,
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  const service = new PayrollRulesService(db as unknown as DrizzleDB);

  return {
    service,
    db,
    onConflictDoUpdate,
    update,
    updates,
    inserted,
    deleteRows,
    execute,
  };
}

describe('Payroll rule set resolution', () => {
  it('returns the rule set in force for the month', async () => {
    const { service, db } = setup([[seed]]);
    const resolved = await service.resolve(
      db as unknown as Parameters<PayrollRulesService['resolve']>[0],
      '2026-03',
    );
    expect(resolved?.ruleVersion).toBe('TW-2026-01');
  });
  it('treats the latest rule set as stale until the sources were checked that month', async () => {
    const resolve = async (row: typeof seed, successor: unknown[] = []) => {
      const { service, db } = setup([[row], successor]);
      return service.resolve(
        db as unknown as Parameters<PayrollRulesService['resolve']>[0],
        '2027-01',
      );
    };
    expect((await resolve(seed))?.stale).toBe(true);
    expect(
      (await resolve({ ...seed, checkedAt: new Date('2026-12-31T15:59:59Z') }))
        ?.stale,
    ).toBe(true);
    expect(
      (await resolve({ ...seed, checkedAt: new Date('2026-12-31T16:00:00Z') }))
        ?.stale,
    ).toBe(false);
    expect((await resolve(seed, [{ id: 'next' }]))?.stale).toBe(false);
  });
  it('reports no rule set rather than guessing rates', async () => {
    const { service, db } = setup([[]]);
    await expect(
      service.resolve(
        db as unknown as Parameters<PayrollRulesService['resolve']>[0],
        '2025-12',
      ),
    ).resolves.toBeNull();
  });
});

describe('Rule set listing', () => {
  const older = { ...seed, id: 'older', effectiveFrom: '2025-01' };
  const list = async (latest: typeof seed) => {
    const { service } = setup([[latest, older]]);
    return service.list();
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-28T04:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('is not stale when the latest period was checked this platform month', async () => {
    const [latest] = await list({
      ...seed,
      checkedAt: new Date('2026-09-30T16:00:00Z'),
    });
    expect(latest.stale).toBe(false);
  });
  it('is stale when the latest period was last checked before this platform month', async () => {
    const [latest] = await list({
      ...seed,
      checkedAt: new Date('2026-09-30T15:59:59Z'),
    });
    expect(latest.stale).toBe(true);
  });
  it('is stale when the latest period was never checked', async () => {
    const [latest] = await list(seed);
    expect(latest.stale).toBe(true);
  });
  it('never marks an older period stale', async () => {
    const [, previous] = await list(seed);
    expect(previous.stale).toBe(false);
  });
  it('lists the ladders whose first grade is below the minimum monthly wage', async () => {
    const outdated = async (rules: Partial<typeof taiwan2026>) => {
      const [latest] = await list({
        ...seed,
        rules: { ...taiwan2026, ...rules },
      });
      return latest.outdatedGrades;
    };
    const raised = { minimumMonthlyWageCents: '3090000' };
    const grades = [30900, 313000];

    expect(await outdated({})).toEqual([]);
    expect(await outdated(raised)).toEqual([
      'laborGrades',
      'occupationalGrades',
      'healthGrades',
    ]);
    expect(
      await outdated({
        ...raised,
        laborGrades: grades,
        occupationalGrades: grades,
      }),
    ).toEqual(['healthGrades']);
  });
});

describe('Official grade ingestion', () => {
  const fetchOk = (body: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(body),
    });

  const laborDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription: '勞工保險投保薪資分級表(116年1月1日起適用)',
          resourceFormat: 'JSON',
          resourceDownloadUrl: 'https://example.test/labor.json',
        },
      ],
    },
  });
  const occupationalDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription:
            '勞工職業災害保險投保薪資分級表(116年1月1日起適用)',
          resourceFormat: 'JSON',
          resourceDownloadUrl: 'https://example.test/occupational.json',
        },
      ],
    },
  });
  const pensionDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription: '勞工退休金月提繳分級表',
          resourceFormat: 'JSON',
          resourceDownloadUrl: 'https://example.test/pension.json',
        },
      ],
    },
  });
  const healthDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription: '116年1月全民健康保險投保金額分級表',
          resourceFormat: 'CSV',
          resourceDownloadUrl: 'https://example.test/health.csv',
        },
      ],
    },
  });
  const laborGrades = JSON.stringify([
    { 適用起日: '1160101', 身分別: '一般勞工', 月投保薪資: '31000' },
    { 適用起日: '1160101', 身分別: '一般勞工', 月投保薪資: '47000' },
    { 適用起日: '1160101', 身分別: '部分工時勞工', 月投保薪資: '11700' },
    { 適用起日: '1160101', 身分別: '部分工時勞工', 月投保薪資: '47000' },
  ]);
  const occupationalGrades = JSON.stringify([
    { 適用起日: '1160101', 月投保薪資: '31000' },
    { 適用起日: '1160101', 月投保薪資: '76000' },
  ]);
  const pensionGrades = JSON.stringify([
    { 生效日: '1160101', '月提繳工資金額/月提繳執行業務所得金額': '1500' },
    { 生效日: '1160101', '月提繳工資金額/月提繳執行業務所得金額': '160000' },
  ]);
  const healthGrades =
    '組別級距,投保等級,月投保金額（元）,實際薪資月額（元）\n' +
    '第一組,1,31000,31000以下\n' +
    '第二組,2,320000,313001以上\n';

  const minimumWageDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription: '最低(基本)工資之制定與調整經過',
          resourceFormat: 'JSON',
          resourceDownloadUrl: 'https://example.test/minimum-wage.json',
        },
      ],
    },
  });
  const occupationalRateDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription:
            '勞工職業災害保險適用行業別及費率表(114年1月1日起適用)',
          resourceFormat: 'JSON',
          resourceDownloadUrl: 'https://example.test/occupational-rates.json',
        },
      ],
    },
  });
  const laborRateDataset = JSON.stringify({
    result: {
      distribution: [
        {
          resourceDescription:
            '勞工保險普通事故及就業保險合計之保險費分擔金額表(自116年1月1日起適用)',
          resourceFormat: 'JSON',
          resourceDownloadUrl: 'https://example.test/labor-rates.json',
        },
      ],
    },
  });
  const laborRates = (rate: string) =>
    JSON.stringify([
      { 勞保普通費率: rate, 就保費率: '1%', 投保薪資: '11100' },
      { 勞保普通費率: rate, 就保費率: '1%', 投保薪資: '45800' },
    ]);
  const minimumWages = JSON.stringify([
    {
      '內容/調整金額（新台幣）': '月薪29,500、時薪196',
      '實施日期（西元）': '20260101',
    },
  ]);
  const occupationalRates = JSON.stringify([
    {
      大分類: '住宿及餐飲業',
      費率編號: '42',
      行業類別: '餐飲業',
      '行業別費率%': '0.13',
      '上下班費率%': '0.07',
    },
  ]);

  const route = (url: string) => {
    if (url.endsWith('/6281')) return fetchOk(minimumWageDataset);
    if (url.endsWith('/6262')) return fetchOk(occupationalRateDataset);
    if (url.endsWith('/6259')) return fetchOk(laborRateDataset);
    if (url.endsWith('labor-rates.json')) return fetchOk(laborRates('12%'));
    if (url.endsWith('minimum-wage.json')) return fetchOk(minimumWages);
    if (url.endsWith('occupational-rates.json'))
      return fetchOk(occupationalRates);
    if (url.endsWith('/6258')) return fetchOk(laborDataset);
    if (url.endsWith('/20251')) return fetchOk(healthDataset);
    if (url.endsWith('/170557')) return fetchOk(occupationalDataset);
    if (url.endsWith('/6274')) return fetchOk(pensionDataset);
    if (url.endsWith('pension.json')) return fetchOk(pensionGrades);
    if (url.endsWith('occupational.json')) return fetchOk(occupationalGrades);
    if (url.endsWith('labor.json')) return fetchOk(laborGrades);
    if (url.endsWith('health.csv')) return fetchOk(healthGrades);

    throw new Error(`unexpected ${url}`);
  };

  afterEach(() => vi.restoreAllMocks());

  it('replaces the ladders and labor rates and carries the other rates forward', async () => {
    const { service, onConflictDoUpdate, updates } = setup([[seed], [seed]]);
    vi.spyOn(global, 'fetch').mockImplementation(
      (input) => route(input as string) as ReturnType<typeof fetch>,
    );

    const { written, skipped, checked } = await service.ingest();

    expect(checked).toBe(true);
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0])).toEqual(['checkedAt']);
    expect(updates[0].checkedAt).toBeInstanceOf(Date);
    expect(written).toEqual(['2027-01']);
    expect(skipped).toEqual([]);
    const [[{ set }]] = onConflictDoUpdate.mock.calls as unknown as [
      [
        {
          set: {
            rules: typeof taiwan2026;
            ratesCarriedFrom: string;
            unconfirmed: string[];
          };
        },
      ],
    ];
    expect(set.rules.minimumMonthlyWageCents).toBe('3100000');
    expect(set.rules.minimumHourlyWageCents).toBe('19600');
    expect(set.unconfirmed).toEqual(['minimumHourlyWageCents']);
    expect(set.rules.laborGrades).toEqual([31000, 47000]);
    expect(set.rules.partTimeLaborGrades).toEqual([11700, 47000]);
    expect(set.rules.healthGrades).toEqual([31000, 320000]);
    expect(set.rules.occupationalGrades).toEqual([31000, 76000]);
    expect(set.rules.pensionGrades).toEqual([1500, 160000]);
    expect(set.rules.laborPercentBp).toBe(1200);
    expect(set.rules.employmentPercentBp).toBe(100);
    expect(set.rules.healthPercentBp).toBe(taiwan2026.healthPercentBp);
    expect(set.rules.withholdingExemptTaxCents).toBe('200000');
    expect(set.ratesCarriedFrom).toBe('2026-01');
  });

  it('corrects a period that was written before its labor rate was published', async () => {
    const prior = {
      ...seed,
      id: 'prior',
      effectiveFrom: '2027-01',
      ruleVersion: 'TW-2027-01',
      ratesCarriedFrom: '2026-01',
    };
    const { service, onConflictDoUpdate } = setup([[seed], [seed, prior]]);
    vi.spyOn(global, 'fetch').mockImplementation(
      (input) => route(input as string) as ReturnType<typeof fetch>,
    );

    const { written } = await service.ingest();

    expect(written).toEqual(['2027-01']);
    const [[{ set }]] = onConflictDoUpdate.mock.calls as unknown as [
      [{ set: { rules: typeof taiwan2026; sources: { url: string }[] } }],
    ];
    expect(set.rules.laborPercentBp).toBe(1200);
    expect(set.sources.map((source) => source.url)).toContain(
      'https://example.test/labor-rates.json',
    );
  });

  it('keeps a later stored period on its own rate while the source still lists the earlier one', async () => {
    const next = {
      ...seed,
      id: 'next',
      effectiveFrom: '2027-01',
      ruleVersion: 'TW-2027-01',
      rules: { ...taiwan2026, laborPercentBp: 1200 },
      ratesCarriedFrom: '2026-01',
    };
    const { service, inserted } = setup([[seed], [seed, next]]);
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/6259'))
        return fetchOk(
          laborRateDataset.replace('116年1月1日', '115年1月1日'),
        ) as ReturnType<typeof fetch>;
      if (url.endsWith('labor-rates.json'))
        return fetchOk(laborRates('11.5%')) as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    await service.ingest();

    const rows = inserted as {
      effectiveFrom: string;
      rules: typeof taiwan2026;
    }[];
    expect(
      rows.find((row) => row.effectiveFrom === '2027-01')?.rules.laborPercentBp,
    ).toBe(1200);
  });

  it('keeps the previous labor rate when the official one is implausible', async () => {
    const { service, onConflictDoUpdate } = setup([[seed], [seed]]);
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('labor-rates.json'))
        return fetchOk(laborRates('0.12%')) as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    const { rejected, checked } = await service.ingest();

    expect(rejected).toEqual(['2027-01']);
    expect(checked).toBe(false);
    const [[{ set }]] = onConflictDoUpdate.mock.calls as unknown as [
      [{ set: { rules: typeof taiwan2026 } }],
    ];
    expect(set.rules.laborPercentBp).toBe(taiwan2026.laborPercentBp);
  });

  it('names the dataset that came back empty', async () => {
    const { service } = setup([[seed], [seed]]);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('minimum-wage.json'))
        return fetchOk('[]') as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    const { checked } = await service.ingest();

    expect(checked).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('6281'));
  });

  it('does not download health ladders older than the stored periods', async () => {
    const { service } = setup([[seed], [seed]]);
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/20251'))
        return fetchOk(
          JSON.stringify({
            result: {
              distribution: [
                {
                  resourceDescription: '114年1月全民健康保險投保金額分級表',
                  resourceFormat: 'CSV',
                  resourceDownloadUrl: 'https://example.test/old.csv',
                },
                ...(
                  JSON.parse(healthDataset) as {
                    result: { distribution: unknown[] };
                  }
                ).result.distribution,
              ],
            },
          }),
        ) as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    await service.ingest();

    expect(fetchSpy.mock.calls.map(([url]) => url)).not.toContain(
      'https://example.test/old.csv',
    );
  });

  it('will not invent a rule set with no earlier rates to inherit', async () => {
    const { service, onConflictDoUpdate } = setup([[], []]);
    vi.spyOn(global, 'fetch').mockImplementation(
      (input) => route(input as string) as ReturnType<typeof fetch>,
    );

    const { written, skipped } = await service.ingest();

    expect(written).toEqual([]);
    expect(skipped).toEqual(['2027-01']);
    expect(onConflictDoUpdate).not.toHaveBeenCalled();
  });

  // https://data.gov.tw/dataset/6281
  it('accepts every raise in the official minimum wage history', async () => {
    const { service, onConflictDoUpdate } = setup([[seed], [seed]]);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('minimum-wage.json'))
        return fetchOk(
          JSON.stringify(
            [
              ['月薪12,365、日薪412、時薪51.5', '19920801'],
              ['月薪15,840、日薪528、時薪66', '19971016'],
              ['月薪17,280、時薪95', '20070701'],
              ['月薪17,880、時薪98', '20110101'],
              ['月薪18,780、時薪103', '20120101'],
              ['月薪20,008、時薪120', '20150701'],
              ['月薪21,009、時薪133', '20170101'],
              ['月薪22,000、時薪140', '20180101'],
              ['月薪23,100、時薪150', '20190101'],
              ['月薪23,800、時薪158', '20200101'],
              ['月薪24,000、時薪160', '20210101'],
              ['月薪25,250、時薪168', '20220101'],
              ['月薪26,400、時薪176', '20230101'],
              ['月薪27,470、時薪183', '20240101'],
              ['月薪28,590、時薪190', '20250101'],
              ['月薪29,500、時薪196', '20260101'],
            ].map(([content, date]) => ({
              '內容/調整金額（新台幣）': content,
              '實施日期（西元）': date,
            })),
          ),
        ) as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    await service.ingest();

    expect(onConflictDoUpdate).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('最低工資資料'),
    );
  });

  it.each([
    ['調降', '月薪29,400、時薪196'],
    ['調降', '月薪29,500、時薪189'],
    ['增加超過一倍', '月薪29,500、時薪1960'],
  ])('ignores the minimum wage feed when a wage is %s', async (_, latest) => {
    const { service } = setup([[seed], [seed]]);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('minimum-wage.json'))
        return fetchOk(
          JSON.stringify([
            {
              '內容/調整金額（新台幣）': '月薪29,500、時薪190',
              '實施日期（西元）': '20250101',
            },
            {
              '內容/調整金額（新台幣）': latest,
              '實施日期（西元）': '20260101',
            },
          ]),
        ) as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    const { checked } = await service.ingest();

    expect(checked).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('最低工資資料出現調降或增加超過一倍'),
    );
  });

  it.each([taiwan2026.minimumHourlyWageCents, '20400'])(
    'replaces a confirmation of %s once the official wage is published',
    async (minimumHourlyWageCents) => {
      const confirmed = {
        ...seed,
        rules: { ...taiwan2026, minimumHourlyWageCents },
        sources: [
          {
            label: '勞動部公告',
            url: 'https://www.mol.gov.tw/announcement',
            confirms: 'minimumHourlyWageCents',
          },
        ],
      };
      const { service, inserted } = setup([[confirmed], [confirmed]]);
      vi.spyOn(global, 'fetch').mockImplementation(
        (input) => route(input as string) as ReturnType<typeof fetch>,
      );

      await service.ingest();

      const row = (
        inserted as {
          effectiveFrom: string;
          rules: typeof taiwan2026;
          sources: { confirms?: string; url: string }[];
        }[]
      ).find(({ effectiveFrom }) => effectiveFrom === '2026-01');
      expect(row?.rules.minimumHourlyWageCents).toBe('19600');
      expect(row?.sources.some(({ confirms }) => confirms)).toBe(false);
      expect(row?.sources.map(({ url }) => url)).toContain(
        'https://example.test/minimum-wage.json',
      );
    },
  );

  it('writes nothing when the official ladders are unchanged', async () => {
    const { service, onConflictDoUpdate } = setup([[seed], [seed]]);
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('labor.json'))
        return fetchOk(
          JSON.stringify(
            taiwan2026.laborGrades.map((wage) => ({
              適用起日: '1150101',
              身分別: '一般勞工',
              月投保薪資: String(wage),
            })),
          ),
        ) as ReturnType<typeof fetch>;
      if (url.endsWith('health.csv'))
        return fetchOk(
          '組別級距,投保等級,月投保金額（元）\n' +
            taiwan2026.healthGrades
              .map((wage, index) => `第一組,${index + 1},${wage}`)
              .join('\n'),
        ) as ReturnType<typeof fetch>;
      if (url.endsWith('/6258'))
        return fetchOk(
          laborDataset.replace('116年1月1日', '115年1月1日'),
        ) as ReturnType<typeof fetch>;

      return fetchOk(
        healthDataset.replace('116年1月', '115年1月'),
      ) as ReturnType<typeof fetch>;
    });

    const { written } = await service.ingest();

    expect(written).toEqual([]);
    expect(onConflictDoUpdate).not.toHaveBeenCalled();
  });

  it('keeps the previous ladder when the official feed is implausible', async () => {
    const { service, onConflictDoUpdate, update } = setup([[seed], [seed]]);
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('health.csv'))
        return fetchOk(
          '組別級距,投保等級,月投保金額（元）\n' +
            taiwan2026.healthGrades
              .map((_, index) => `第一組,${index + 1},${index + 1}`)
              .join('\n'),
        ) as ReturnType<typeof fetch>;

      return route(url) as ReturnType<typeof fetch>;
    });

    const { written, rejected, checked } = await service.ingest();

    expect(written).toEqual(['2027-01']);
    expect(rejected).toEqual(['2027-01']);
    expect(checked).toBe(false);
    expect(update).not.toHaveBeenCalled();
    const [[{ set }]] = onConflictDoUpdate.mock.calls as unknown as [
      [
        {
          set: {
            rules: typeof taiwan2026;
            sources: { label: string; url: string }[];
          };
        },
      ],
    ];
    expect(set.rules.healthGrades).toEqual(taiwan2026.healthGrades);
    expect(set.rules.laborGrades).toEqual([31000, 47000]);
    expect(set.sources.map((source) => source.url)).not.toContain(
      'https://example.test/health.csv',
    );
  });

  it('keeps the source of the ladder it could not refresh', async () => {
    const laborSource = {
      label: '勞工保險投保薪資分級表 (data.gov.tw/dataset/6258)',
      url: 'https://example.test/previous-labor.json',
    };
    const prior = {
      ...seed,
      id: 'prior',
      effectiveFrom: '2027-01',
      ruleVersion: 'TW-2027-01',
      ratesCarriedFrom: '2026-01',
      sources: [
        laborSource,
        {
          label: '全民健康保險投保金額分級表 (data.gov.tw/dataset/20251)',
          url: 'https://example.test/previous-health.csv',
        },
      ],
    };
    const { service, onConflictDoUpdate } = setup([[seed], [seed, prior]]);
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/6258')) throw new Error('ECONNREFUSED');

      return route(url) as ReturnType<typeof fetch>;
    });

    const { written } = await service.ingest();

    expect(written).toEqual(['2027-01']);
    const [[{ set }]] = onConflictDoUpdate.mock.calls as unknown as [
      [{ set: { sources: { label: string; url: string }[] } }],
    ];
    expect(set.sources).toContainEqual(laborSource);
    expect(set.sources.map((source) => source.url)).toContain(
      'https://example.test/health.csv',
    );
  });
  it('leaves the ladders alone when a source is unreachable', async () => {
    const { service, onConflictDoUpdate, update } = setup([[seed], [seed]]);
    vi.spyOn(global, 'fetch').mockRejectedValue(
      new Error('ECONNREFUSED') as never,
    );

    const { written, skipped, checked } = await service.ingest();

    expect(checked).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(written).toEqual([]);
    expect(skipped).toEqual([]);
    expect(onConflictDoUpdate).not.toHaveBeenCalled();
  });
});

describe('National holiday ingestion', () => {
  const fetchOk = (body: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(body),
    });
  const calendar = (rows: string[]) =>
    '\uFEFF西元日期,星期,是否放假,備註\n' + rows.join('\n') + '\n';
  const resource = (description: string, url: string) => ({
    resourceDescription: description,
    resourceFormat: 'CSV',
    resourceDownloadUrl: url,
  });
  const dataset = JSON.stringify({
    result: {
      distribution: [
        resource(
          '113年中華民國政府行政機關辦公日曆表',
          'https://example.test/2024.csv',
        ),
        resource(
          '114年中華民國政府行政機關辦公日曆表',
          'https://example.test/2025.csv',
        ),
        resource(
          '115年中華民國政府行政機關辦公日曆表',
          'https://example.test/2026.csv',
        ),
        resource(
          '116年中華民國政府行政機關辦公日曆表(1160615更新)',
          'https://example.test/2027-revised.csv',
        ),
        resource(
          '116年中華民國政府行政機關辦公日曆表',
          'https://example.test/2027.csv',
        ),
      ],
    },
  });
  const csvs: Record<string, string> = {
    'https://example.test/2024.csv': calendar(['20240101,一,2,開國紀念日']),
    'https://example.test/2025.csv': calendar([
      '20250101,三,2,開國紀念日',
      '20250102,四,0,',
    ]),
    'https://example.test/2026.csv': calendar([
      '20260101,四,2,開國紀念日',
      '20270101,五,2,開國紀念日',
    ]),
    'https://example.test/2027.csv': calendar(['20270101,五,2,開國紀念日']),
    'https://example.test/2027-revised.csv': calendar([
      '20270101,五,2,開國紀念日',
      '20270208,一,2,春節',
    ]),
  };
  const ingest = async (
    rows: unknown[][],
    overrides: Record<string, string | null> = {},
  ) => {
    const mocks = setup(rows);
    const bodies = { ...csvs, ...overrides };
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/14718'))
        return fetchOk(dataset) as ReturnType<typeof fetch>;
      if (bodies[url] === null)
        return Promise.resolve({ ok: false, status: 404 }) as ReturnType<
          typeof fetch
        >;
      if (bodies[url]) return fetchOk(bodies[url]) as ReturnType<typeof fetch>;

      throw new Error(`unexpected ${url}`);
    });
    const result = await mocks.service.ingestHolidays();

    return {
      ...mocks,
      ...result,
      fetched: fetchSpy.mock.calls.map(([url]) => url),
    };
  };
  const lastYearStored = [{ date: '2025-01-01' }];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T04:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('rewrites the current and later years on every run', async () => {
    const { written, missing, inserted, deleteRows, execute, fetched } =
      await ingest([lastYearStored]);

    expect(written).toEqual([2026, 2027]);
    expect(missing).toEqual([]);
    expect(fetched).not.toContain('https://example.test/2025.csv');
    expect(deleteRows).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(inserted).toEqual([
      [{ date: '2026-01-01', name: '開國紀念日' }],
      [
        { date: '2027-01-01', name: '開國紀念日' },
        { date: '2027-02-08', name: '春節' },
      ],
    ]);
  });
  it('backfills last year when it is missing from the calendar', async () => {
    const { written, inserted } = await ingest([[], []]);

    expect(written).toEqual([2025, 2026, 2027]);
    expect(inserted[0]).toEqual([{ date: '2025-01-01', name: '開國紀念日' }]);
  });
  it('neither fetches nor writes a year older than last year', async () => {
    const { written, fetched } = await ingest([[], []]);

    expect(written).not.toContain(2024);
    expect(fetched).not.toContain('https://example.test/2024.csv');
  });
  it('leaves last year untouched when its calendar is unreachable', async () => {
    const { written, deleteRows } = await ingest([[]], {
      'https://example.test/2025.csv': null,
    });

    expect(written).toEqual([2026, 2027]);
    expect(deleteRows).toHaveBeenCalledTimes(2);
  });
  it('skips last year when another run wrote it before the lock', async () => {
    const { written, deleteRows, inserted } = await ingest([
      [],
      lastYearStored,
    ]);

    expect(written).toEqual([2026, 2027]);
    expect(deleteRows).toHaveBeenCalledTimes(2);
    expect(inserted.flat()).not.toContainEqual(
      expect.objectContaining({ date: '2025-01-01' }),
    );
  });
  it('reports the required years it could not write, next year only from November', async () => {
    const unreachable = {
      'https://example.test/2026.csv': null,
      'https://example.test/2027-revised.csv': null,
    };

    expect((await ingest([lastYearStored], unreachable)).missing).toEqual([
      2026, 2027,
    ]);

    vi.setSystemTime(new Date('2026-10-31T04:00:00Z'));
    expect((await ingest([lastYearStored], unreachable)).missing).toEqual([
      2026,
    ]);
  });
  it('fetches only the latest revision of a year', async () => {
    const { fetched } = await ingest([lastYearStored]);

    expect(fetched).toContain('https://example.test/2027-revised.csv');
    expect(fetched).not.toContain('https://example.test/2027.csv');
  });
});

describe('Minimum wage confirmation', () => {
  const pending = {
    ...seed,
    unconfirmed: ['minimumHourlyWageCents'],
  };
  const dto = {
    minimumHourlyWageCents: '20400',
    sourceLabel: '勞動部 最低工資公告',
    sourceUrl: 'https://www.mol.gov.tw/announcement',
  };
  it('records the announced hourly wage and clears the pending flag', async () => {
    const { service, updates } = setup([[pending]]);
    await service.confirm('2026-01', dto);
    const [set] = updates as {
      rules: typeof taiwan2026;
      unconfirmed: string[];
      sources: { label: string; url: string }[];
    }[];
    expect(updates).toHaveLength(1);
    expect(set.rules.minimumHourlyWageCents).toBe('20400');
    expect(set.unconfirmed).toEqual([]);
    expect(set.sources).toContainEqual({
      label: dto.sourceLabel,
      url: dto.sourceUrl,
      confirms: 'minimumHourlyWageCents',
    });
  });
  it('reports the confirmed period as stale only while it is the latest unchecked one', async () => {
    const confirm = async (successor: unknown[]) => {
      const { service } = setup([[pending], [], successor]);
      return service.confirm('2026-01', dto);
    };
    expect((await confirm([]))?.stale).toBe(true);
    expect((await confirm([{ id: 'next' }]))?.stale).toBe(false);
  });
  it('reports the outdated ladders of the confirmed period', async () => {
    const { service } = setup([
      [
        {
          ...pending,
          rules: { ...taiwan2026, minimumMonthlyWageCents: '3090000' },
        },
      ],
    ]);
    expect((await service.confirm('2026-01', dto)).outdatedGrades).toEqual([
      'laborGrades',
      'occupationalGrades',
      'healthGrades',
    ]);
  });
  it('answers an unknown period with the notFound code', async () => {
    const { service, update } = setup([[]]);
    await expect(service.confirm('2099-01', dto)).rejects.toMatchObject({
      status: 404,
      response: { code: 'notFound' },
    });
    expect(update).not.toHaveBeenCalled();
  });
  it('refuses an hourly wage below the previous period', async () => {
    const { service, update } = setup([
      [{ ...pending, effectiveFrom: '2027-01' }],
      [seed],
    ]);
    await expect(
      service.confirm('2027-01', { ...dto, minimumHourlyWageCents: '19500' }),
    ).rejects.toThrow('implausibleMinimumWage');
    expect(update).not.toHaveBeenCalled();
  });
  it.each([
    ['39200', true],
    ['39201', false],
  ])(
    'accepts an hourly wage up to twice the previous period (%s)',
    async (minimumHourlyWageCents, accepted) => {
      const { service, update } = setup([
        [{ ...pending, effectiveFrom: '2027-01' }],
        [seed],
      ]);
      const confirmation = service.confirm('2027-01', {
        ...dto,
        minimumHourlyWageCents,
      });
      if (accepted) await expect(confirmation).resolves.toBeDefined();
      else await expect(confirmation).rejects.toThrow('implausibleMinimumWage');
      expect(update).toHaveBeenCalledTimes(accepted ? 1 : 0);
    },
  );
  it('lets a mistyped confirmation be lowered back to the announced wage', async () => {
    const { service, updates } = setup([
      [
        {
          ...seed,
          effectiveFrom: '2027-01',
          rules: { ...taiwan2026, minimumHourlyWageCents: '204000' },
          sources: [
            {
              label: '打錯的公告',
              url: 'https://www.mol.gov.tw/wrong',
              confirms: 'minimumHourlyWageCents',
            },
          ],
        },
      ],
      [seed],
    ]);
    await service.confirm('2027-01', dto);
    const [set] = updates as {
      rules: typeof taiwan2026;
      sources: { label: string }[];
    }[];
    expect(set.rules.minimumHourlyWageCents).toBe('20400');
    expect(set.sources.map(({ label }) => label)).toEqual([dto.sourceLabel]);
  });
  it('refuses to overwrite a wage that came from the official source', async () => {
    const { service, update } = setup([[seed]]);
    await expect(service.confirm('2026-01', dto)).rejects.toMatchObject({
      status: 409,
      response: { code: 'invalidPayrollState' },
    });
    expect(update).not.toHaveBeenCalled();
  });
  it('corrects the later periods that inherited the same confirmation', async () => {
    const mistyped = {
      ...seed,
      rules: { ...taiwan2026, minimumHourlyWageCents: '24000' },
      sources: [
        {
          label: dto.sourceLabel,
          url: dto.sourceUrl,
          confirms: 'minimumHourlyWageCents',
        },
      ],
    };
    const { service, updates } = setup([
      [{ ...mistyped, effectiveFrom: '2027-01' }],
      [seed],
      [
        { ...mistyped, effectiveFrom: '2027-05' },
        { ...mistyped, effectiveFrom: '2027-07' },
        {
          ...mistyped,
          effectiveFrom: '2028-01',
          unconfirmed: ['minimumHourlyWageCents'],
        },
        { ...mistyped, effectiveFrom: '2028-05' },
      ],
    ]);
    await service.confirm('2027-01', dto);
    expect(
      (updates as { rules: typeof taiwan2026 }[]).map(
        ({ rules }) => rules.minimumHourlyWageCents,
      ),
    ).toEqual(['20400', '20400', '20400']);
  });
  it('reports an unknown period', async () => {
    const { service } = setup([[]]);
    await expect(service.confirm('2030-01', dto)).rejects.toThrow();
  });
});

describe('Payroll data issues', () => {
  const NOVEMBER = new Date('2026-11-04T04:00:00Z');
  const hoursBefore = (now: Date, hours: number) =>
    new Date(now.getTime() - hours * 60 * 60 * 1000);
  const issues = (rows: unknown[][], now = NOVEMBER) =>
    setup(rows).service.dataIssues(now);
  const stored = [{ date: 'stored' }];
  const confirmed = {
    ...seed,
    rules: {
      ...taiwan2026,
      withholdingTable: { ...taiwan2026.withholdingTable, year: 2027 },
      confirmedYears: { employmentInsuredWageCap: 2027, healthRates: 2027 },
    },
  };
  const checked = { ...confirmed, checkedAt: hoursBefore(NOVEMBER, 8) };

  it('reports nothing when the latest rules are checked and the holidays exist', async () => {
    expect(await issues([[checked], stored, stored])).toEqual([]);
  });

  it('reports rules whose latest period was not checked in the last three days', async () => {
    expect(
      await issues([
        [{ ...confirmed, checkedAt: hoursBefore(NOVEMBER, 80) }],
        stored,
        stored,
      ]),
    ).toEqual([{ kind: 'rulesUnchecked' }]);
    expect(
      await issues([
        [checked, { ...confirmed, effectiveFrom: '2027-01' }],
        stored,
        stored,
      ]),
    ).toEqual([{ kind: 'rulesUnchecked' }]);
  });

  it('reports periods whose hourly minimum wage is unconfirmed', async () => {
    expect(
      await issues([
        [{ ...checked, unconfirmed: ['minimumHourlyWageCents'] }],
        stored,
        stored,
      ]),
    ).toEqual([{ kind: 'minimumWageUnconfirmed', periods: ['2026-01'] }]);
  });

  it('requires the next year’s holidays from November', async () => {
    const october = new Date('2026-10-31T04:00:00Z');

    expect(await issues([[checked], stored, []])).toEqual([
      { kind: 'holidaysMissing', years: ['2027'] },
    ]);
    expect(
      await issues(
        [[{ ...confirmed, checkedAt: hoursBefore(october, 8) }], stored, []],
        october,
      ),
    ).toEqual([]);
  });

  it('lists the yearly items not yet confirmed for the next year from November', async () => {
    const october = new Date('2026-10-31T04:00:00Z');
    const confirmedFor2026 = {
      ...seed,
      rules: {
        ...taiwan2026,
        confirmedYears: { employmentInsuredWageCap: 2026, healthRates: 2026 },
      },
    };

    expect(
      await issues([
        [{ ...confirmedFor2026, checkedAt: hoursBefore(NOVEMBER, 8) }],
        stored,
        stored,
      ]),
    ).toEqual([
      {
        kind: 'yearlyItemsOutdated',
        year: '2027',
        items: ['withholdingTable', 'employmentInsuredWageCap', 'healthRates'],
      },
    ]);
    expect(
      await issues(
        [[{ ...confirmedFor2026, checkedAt: hoursBefore(october, 8) }], stored],
        october,
      ),
    ).toEqual([]);
  });

  it('lists health grades still below the minimum wage of the latest period', async () => {
    expect(
      await issues([
        [
          {
            ...checked,
            rules: { ...checked.rules, minimumMonthlyWageCents: '3090000' },
          },
        ],
        stored,
        stored,
      ]),
    ).toEqual([
      { kind: 'yearlyItemsOutdated', year: '2027', items: ['healthGrades'] },
    ]);
  });
});
