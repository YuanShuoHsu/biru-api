import type { EcpayAddInvoiceWordSettingService } from './ecpay-add-invoice-word-setting.service.js';
import type { EcpayGetGovInvoiceWordSettingService } from './ecpay-get-gov-invoice-word-setting.service.js';
import type { EcpayGetInvoiceWordSettingService } from './ecpay-get-invoice-word-setting.service.js';
import type { EcpayInvoiceAlertsService } from './ecpay-invoice-alerts.service.js';
import { EcpaySyncInvoiceWordSettingsService } from './ecpay-sync-invoice-word-settings.service.js';
import type { EcpayUpdateInvoiceWordStatusService } from './ecpay-update-invoice-word-status.service.js';

const NOT_ENABLED = 1;
const IN_USE = 2;
const DISABLED = 3;

type Range = {
  end: string;
  header: string;
  start: string;
  term: number;
  used?: string;
  useStatus?: number;
  year: string;
};

describe('EcpaySyncInvoiceWordSettingsService', () => {
  const getGov = vi.fn();
  const getExisting = vi.fn();
  const add = vi.fn();
  const update = vi.fn();
  const alertNumberRange = vi.fn();
  let service: EcpaySyncInvoiceWordSettingsService;
  let gov: Range[];
  let existing: Range[];

  const toInfo = (range: Range) => ({
    InvType: '07',
    InvoiceEnd: range.end,
    InvoiceHeader: range.header,
    InvoiceStart: range.start,
    InvoiceTerm: range.term,
  });

  const range = (overrides: Partial<Range> = {}): Range => ({
    end: '10000999',
    header: 'AB',
    start: '10000000',
    term: 6,
    year: '115',
    ...overrides,
  });

  const alerts = () => alertNumberRange.mock.calls.map(([issue]) => issue);

  beforeEach(() => {
    vi.useFakeTimers({
      now: new Date('2026-12-10T04:00:00Z'),
      toFake: ['Date'],
    });
    gov = [];
    existing = [];
    getGov.mockReset().mockImplementation(({ rocYear }: { rocYear: string }) =>
      Promise.resolve({
        InvoiceInfo: gov.filter(({ year }) => year === rocYear).map(toInfo),
        RtnCode: 1,
        RtnMsg: '成功',
      }),
    );
    getExisting
      .mockReset()
      .mockImplementation(
        ({ invoiceTerm, rocYear }: { invoiceTerm: number; rocYear: string }) =>
          Promise.resolve({
            InvoiceInfo: existing
              .filter(
                ({ term, year }) => term === invoiceTerm && year === rocYear,
              )
              .map((found) => ({
                ...toInfo(found),
                InvoiceNo: found.used ?? found.start,
                TrackID: `${found.header}${found.start}`,
                UseStatus: found.useStatus ?? IN_USE,
              })),
            RtnCode: 1,
          }),
      );
    add.mockReset().mockResolvedValue({ RtnCode: 1, TrackID: 'new' });
    update.mockReset().mockResolvedValue({ RtnCode: 1 });
    alertNumberRange.mockReset().mockResolvedValue(undefined);
    service = new EcpaySyncInvoiceWordSettingsService(
      {
        getGovInvoiceWordSetting: getGov,
      } as unknown as EcpayGetGovInvoiceWordSettingService,
      {
        getInvoiceWordSetting: getExisting,
      } as unknown as EcpayGetInvoiceWordSettingService,
      {
        addInvoiceWordSetting: add,
      } as unknown as EcpayAddInvoiceWordSettingService,
      {
        updateInvoiceWordStatus: update,
      } as unknown as EcpayUpdateInvoiceWordStatusService,
      { alertNumberRange } as unknown as EcpayInvoiceAlertsService,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('號碼夠用時不通知', async () => {
    gov = [range()];
    existing = [range({ used: '10000100' })];

    await service.syncScheduled();

    expect(add).not.toHaveBeenCalled();
    expect(alertNumberRange).not.toHaveBeenCalled();
  });

  it('本期剩餘號碼偏低時通知，帶上剩餘張數', async () => {
    gov = [range()];
    existing = [range({ used: '10000849' })];

    await service.syncScheduled();

    expect(alerts()).toEqual([
      { kind: 'low', period: '2026/11-12', reason: null, remaining: 150 },
    ]);
  });

  it('同一期還有未啟用的下一段時，合計剩餘張數', async () => {
    const reserve = range({ end: '20000999', start: '20000000' });
    gov = [range(), reserve];
    existing = [
      range({ used: '10000990' }),
      { ...reserve, useStatus: NOT_ENABLED },
    ];
    update.mockResolvedValue({ RtnCode: 0, RtnMsg: '已有使用中的字軌' });

    await service.syncScheduled();

    expect(alertNumberRange).not.toHaveBeenCalled();
  });

  it('取號量少的字軌依比例判斷，不會一開始就通知', async () => {
    gov = [range({ end: '10000149' })];
    existing = [range({ end: '10000149', used: '10000010' })];
    await service.syncScheduled();
    expect(alertNumberRange).not.toHaveBeenCalled();

    existing = [range({ end: '10000149', used: '10000129' })];
    await service.syncScheduled();
    expect(alerts()).toEqual([
      expect.objectContaining({ kind: 'low', remaining: 20 }),
    ]);
  });

  it.each([
    ['沒有配號', () => {}],
    [
      '字軌已停用',
      () => {
        gov = [range()];
        existing = [range({ useStatus: DISABLED })];
      },
    ],
    [
      '號碼用完',
      () => {
        gov = [range()];
        existing = [range({ used: '10000999' })];
      },
    ],
    [
      '新增後啟用失敗',
      () => {
        gov = [range()];
        update.mockResolvedValue({ RtnCode: 0, RtnMsg: '失敗' });
      },
    ],
  ])('本期%s時通知沒有可用號碼', async (_, arrange) => {
    arrange();

    await service.syncScheduled();

    expect(alerts()).toEqual([
      expect.objectContaining({ kind: 'exhausted', period: '2026/11-12' }),
    ]);
  });

  it('換期前 10 天起，下一期沒有啟用的字軌就通知；補上後不再通知', async () => {
    gov = [range()];
    existing = [range()];
    vi.setSystemTime(new Date('2026-12-21T15:00:00Z'));
    await service.syncScheduled();
    expect(alertNumberRange).not.toHaveBeenCalled();

    vi.setSystemTime(new Date('2026-12-21T16:00:00Z'));
    await service.syncScheduled();
    expect(alerts()).toEqual([
      expect.objectContaining({
        kind: 'nextTermMissing',
        period: '2027/01-02',
      }),
    ]);

    alertNumberRange.mockClear();
    gov.push(range({ header: 'CD', term: 1, year: '116' }));
    await service.syncScheduled();
    expect(add).toHaveBeenCalledTimes(1);
    expect(alertNumberRange).not.toHaveBeenCalled();
  });

  it('單次同步失敗不通知，連續兩次才通知；成功後重新計算', async () => {
    gov = [range()];
    existing = [range()];
    getGov.mockRejectedValueOnce(new Error('500'));
    await service.syncScheduled();
    await service.syncScheduled();
    getGov.mockRejectedValueOnce(new Error('500'));
    await service.syncScheduled();
    expect(alertNumberRange).not.toHaveBeenCalled();

    getGov.mockResolvedValueOnce({
      InvoiceInfo: [],
      RtnCode: 0,
      RtnMsg: '查無資料',
    });
    await service.syncScheduled();
    expect(alerts()).toEqual([
      {
        kind: 'syncFailed',
        period: '2026/11-12',
        reason: '0 查無資料',
        remaining: 0,
      },
    ]);
  });
});
