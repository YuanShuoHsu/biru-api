import {
  DEFAULT_ORDERS_PER_STAFF_HOUR,
  sameWeekdayHours,
  type StaffCapacity,
  staffCapacity,
  staffingDemand,
  type StaffingSamples,
} from './staffing-demand.js';

const HOUR_MS = 60 * 60 * 1000;

const noSamples: StaffingSamples = {
  storeOrders: [],
  brandOrdersPerStore: [],
};

const defaultCapacity = staffCapacity(null, []);

const capacityOf = (value: number): StaffCapacity => ({
  value,
  source: 'store',
});

describe('sameWeekdayHours', () => {
  it('取之前 8 週同星期同小時，跳過還沒結束的那週', () => {
    expect(sameWeekdayHours(1000, 2000)).toEqual(
      Array.from({ length: 8 }, (_, index) => 1000 - 168 * (index + 1)),
    );
    expect(sameWeekdayHours(2000, 2000)[0]).toBe(2000 - 168);
    expect(sameWeekdayHours(2000 + 167, 2000)[0]).toBe(2000 - 1);
    expect(sameWeekdayHours(2000 + 168, 2000)[0]).toBe(2000 - 168);
  });
});

describe('staffCapacity', () => {
  it('門市有實測產能時用門市的', () => {
    expect(
      staffCapacity({ busyMs: 2 * HOUR_MS, intervals: 11 }, [
        { busyMs: HOUR_MS, intervals: 100 },
      ]),
    ).toEqual({ value: 5.5, source: 'store' });
  });

  it('門市沒有時合計全品牌各門市的忙碌人時與單量，不是平均各店的產能', () => {
    expect(
      staffCapacity(null, [
        { busyMs: 3 * HOUR_MS, intervals: 30 },
        { busyMs: HOUR_MS, intervals: 2 },
      ]),
    ).toEqual({ value: 8, source: 'brand' });
  });

  it('全品牌也沒有時用預設值', () => {
    expect(staffCapacity(null, [])).toEqual({
      value: DEFAULT_ORDERS_PER_STAFF_HOUR,
      source: 'default',
    });
  });
});

describe('staffingDemand', () => {
  it('門市資料足夠時用門市的單量中位數', () => {
    expect(
      staffingDemand(
        {
          storeOrders: [10, 12, 14, 20],
          brandOrdersPerStore: [100, 100, 100, 100],
        },
        capacityOf(5.5),
        [],
      ),
    ).toEqual({
      forecastOrders: 13,
      forecastSource: 'store',
      ordersPerStaff: 5.5,
      capacitySource: 'store',
      requiredStaff: 3,
      teams: [],
    });
  });

  it('門市不到 4 週時改用全品牌的每店平均單量', () => {
    expect(
      staffingDemand(
        {
          storeOrders: [10, 12, 14],
          brandOrdersPerStore: [8, 8, 10, 10],
        },
        { value: 4, source: 'brand' },
        [],
      ),
    ).toMatchObject({
      forecastOrders: 9,
      forecastSource: 'brand',
      ordersPerStaff: 4,
      capacitySource: 'brand',
      requiredStaff: 3,
    });
  });

  it('全品牌也不足時不預測單量，產能用預設值，只排每組最低人數', () => {
    expect(
      staffingDemand(
        {
          ...noSamples,
          storeOrders: [1, 1, 1],
          brandOrdersPerStore: [1, 1, 1],
        },
        defaultCapacity,
        [
          { teamId: 'bar', teamName: 'bar', available: 3, scheduledHours: 0 },
          {
            teamId: 'kitchen',
            teamName: 'kitchen',
            available: 1,
            scheduledHours: 0,
          },
        ],
      ),
    ).toEqual({
      forecastOrders: null,
      forecastSource: 'default',
      ordersPerStaff: DEFAULT_ORDERS_PER_STAFF_HOUR,
      capacitySource: 'default',
      requiredStaff: 2,
      teams: [
        { teamId: 'bar', teamName: 'bar', staff: 1 },
        { teamId: 'kitchen', teamName: 'kitchen', staff: 1 },
      ],
    });
  });

  it('沒有可上班成員的組別不排人', () => {
    expect(
      staffingDemand(
        { ...noSamples, storeOrders: [0, 0, 0, 0] },
        defaultCapacity,
        [
          { teamId: 'bar', teamName: 'bar', available: 2, scheduledHours: 4 },
          {
            teamId: 'empty',
            teamName: 'empty',
            available: 0,
            scheduledHours: 0,
          },
        ],
      ),
    ).toMatchObject({
      requiredStaff: 1,
      teams: [
        { teamId: 'bar', teamName: 'bar', staff: 1 },
        { teamId: 'empty', teamName: 'empty', staff: 0 },
      ],
    });
  });

  const demandOf = (orders: number) => ({
    ...noSamples,
    storeOrders: [orders, orders, orders, orders],
  });

  it('多出的人數依各組過去同時段的排定工時比例分配', () => {
    expect(
      staffingDemand(demandOf(5), capacityOf(1), [
        { teamId: 'bar', teamName: 'bar', available: 10, scheduledHours: 30 },
        {
          teamId: 'kitchen',
          teamName: 'kitchen',
          available: 10,
          scheduledHours: 10,
        },
      ]).teams,
    ).toEqual([
      { teamId: 'bar', teamName: 'bar', staff: 4 },
      { teamId: 'kitchen', teamName: 'kitchen', staff: 1 },
    ]);
  });

  it('沒有歷史時平均分配', () => {
    expect(
      staffingDemand(demandOf(4), capacityOf(1), [
        { teamId: 'bar', teamName: 'bar', available: 10, scheduledHours: 0 },
        {
          teamId: 'kitchen',
          teamName: 'kitchen',
          available: 10,
          scheduledHours: 0,
        },
      ]).teams,
    ).toEqual([
      { teamId: 'bar', teamName: 'bar', staff: 2 },
      { teamId: 'kitchen', teamName: 'kitchen', staff: 2 },
    ]);
  });

  it('組別排滿可上班人數後，其餘分給其他組；全部排滿時所需人數不變', () => {
    expect(
      staffingDemand(demandOf(6), capacityOf(1), [
        { teamId: 'bar', teamName: 'bar', available: 2, scheduledHours: 30 },
        {
          teamId: 'kitchen',
          teamName: 'kitchen',
          available: 10,
          scheduledHours: 0,
        },
      ]).teams,
    ).toEqual([
      { teamId: 'bar', teamName: 'bar', staff: 2 },
      { teamId: 'kitchen', teamName: 'kitchen', staff: 4 },
    ]);
    expect(
      staffingDemand(demandOf(6), capacityOf(1), [
        { teamId: 'bar', teamName: 'bar', available: 2, scheduledHours: 30 },
      ]),
    ).toMatchObject({
      requiredStaff: 6,
      teams: [{ teamId: 'bar', teamName: 'bar', staff: 2 }],
    });
  });
});
