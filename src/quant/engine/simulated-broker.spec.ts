import type { SubmittedOrder } from './bot-session.js';
import { SimulatedBroker, walkDepth } from './simulated-broker.js';

const order = (overrides: Partial<SubmittedOrder>): SubmittedOrder => ({
  clientOrderId: 'c1',
  filledAmount: 0,
  filledSize: 0,
  id: 'o1',
  side: 'BUY',
  status: 'open',
  type: 'LIMIT',
  ...overrides,
});

const createBroker = (price: number | null, market: 'PERP' | 'SPOT' = 'SPOT') =>
  new SimulatedBroker(
    { averagePrice: () => Promise.resolve(price), lastPrice: () => 100 },
    () => 1,
    market,
  );

describe('SimulatedBroker', () => {
  it('現貨市價買單依金額換算數量，手續費扣基礎幣', async () => {
    const submitted = order({ amount: 200, type: 'MARKET' });

    await expect(createBroker(100).submit(submitted)).resolves.toEqual([
      {
        fee: 2 * 0.0005,
        feeAsset: 'base',
        orderId: 'o1',
        price: 100,
        side: 'BUY',
        size: 2,
        time: 1,
      },
    ]);
    expect(submitted).toMatchObject({
      filledAmount: 200,
      filledSize: 2,
      status: 'filled',
    });
  });

  it.each([
    ['現貨賣出', 'SPOT', 'SELL'],
    ['合約買進', 'PERP', 'BUY'],
  ] as const)('%s的手續費扣計價幣', async (_, market, side) => {
    const [fill] = await createBroker(100, market).submit(
      order({ side, size: 2, type: 'MARKET' }),
    );

    expect(fill).toMatchObject({ fee: 0.1, feeAsset: 'quote' });
  });

  it('掛在現價之外的限價單不立即成交，價格碰到才以掛單價成交', async () => {
    const broker = createBroker(100, 'PERP');
    const buy = order({ price: 90, size: 1 });
    const sell = order({ id: 'o2', price: 110, side: 'SELL', size: 1 });

    await expect(broker.submit(buy)).resolves.toEqual([]);
    await expect(broker.submit(sell)).resolves.toEqual([]);

    expect(broker.match(100, [buy, sell])).toEqual([]);
    expect(broker.match(85, [buy, sell])).toMatchObject([
      { fill: { fee: 90 * 0.0002, price: 90 }, orderId: 'o1' },
    ]);
    expect(broker.match(110, [buy, sell])).toMatchObject([{ orderId: 'o2' }]);
  });

  it('深度不足時不成交', async () => {
    await expect(
      createBroker(null).submit(order({ amount: 200, type: 'MARKET' })),
    ).rejects.toThrow('Insufficient liquidity');
  });
});

describe('walkDepth', () => {
  const levels: [number, number][] = [
    [100, 1],
    [110, 2],
  ];

  it('逐檔吃單算出成交均價', () => {
    expect(walkDepth(levels, { size: 1 })).toBe(100);
    expect(walkDepth(levels, { size: 2 })).toBe(105);
    expect(walkDepth(levels, { amount: 210 })).toBe(105);
  });

  it('所有檔位都吃完仍不夠時沒有均價', () => {
    expect(walkDepth(levels, { size: 3.1 })).toBeNull();
    expect(walkDepth(levels, { amount: 321 })).toBeNull();
  });
});
