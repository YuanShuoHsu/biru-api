import {
  PionexApiError,
  type PionexRestClient,
} from '../pionex/pionex-rest.client.js';
import type { PionexPositionMode } from '../pionex/pionex.types.js';

import type { SubmittedOrder } from './bot-session.js';
import { PionexFuturesBroker } from './pionex-futures-broker.js';
import type { SymbolSpec } from './types.js';

vi.mock('node:timers/promises', () => ({
  setTimeout: () => Promise.resolve(),
}));

const spec: SymbolSpec = {
  amountPrecision: 2,
  base: 'BTC',
  maxTradeSize: 10,
  minAmount: 5,
  minTradeSize: 0.0001,
  pricePrecision: 2,
  quote: 'USDT',
  sizePrecision: 4,
  symbol: 'BTC_USDT_PERP',
};

const submitted = (
  overrides: Partial<SubmittedOrder> = {},
): SubmittedOrder => ({
  clientOrderId: 'c1',
  filledAmount: 0,
  filledSize: 0,
  id: 'o1',
  side: 'BUY',
  size: 0.5,
  status: 'open',
  type: 'MARKET',
  ...overrides,
});

const createBroker = ({
  direction = 'long',
  hasLease = true,
  mode = 'BUYSELL',
}: {
  direction?: 'long' | 'short';
  hasLease?: boolean;
  mode?: PionexPositionMode;
} = {}) => {
  const exchange = {
    filledAmount: '50',
    filledSize: '0.5',
    orderId: '42',
    size: '0.5',
    status: 'CLOSED',
  };
  const positions: object[] = [];
  const signed = vi.fn(
    (
      _credentials: unknown,
      method: string,
      path: string,
      _options?: { body?: unknown },
    ): Promise<unknown> => {
      if (method !== 'GET') return Promise.resolve({});
      if (path.endsWith('orderByClientOrderId'))
        return Promise.resolve(exchange);
      if (path.endsWith('positions')) return Promise.resolve({ positions });
      return Promise.resolve({
        fills: [
          {
            fee: '-0.025',
            id: '1',
            price: '100',
            side: 'BUY',
            size: '0.5',
            timestamp: 1,
          },
        ],
      });
    },
  );

  return {
    broker: new PionexFuturesBroker(
      { signed } as unknown as PionexRestClient,
      { apiKey: 'k', apiSecret: 's' },
      spec,
      () => hasLease,
      { direction, mode },
    ),
    exchange,
    positions,
    signed,
  };
};

describe('PionexFuturesBroker', () => {
  it('沒有引擎租約，或不是以數量下的市價單時不送出', async () => {
    const lost = createBroker({ hasLease: false });
    await expect(lost.broker.submit(submitted())).rejects.toThrow(
      'Engine lease lost',
    );
    expect(lost.signed).not.toHaveBeenCalled();

    const { broker, signed } = createBroker();
    for (const order of [
      submitted({ price: 100, type: 'LIMIT' }),
      submitted({ amount: 50, size: undefined }),
    ])
      await expect(broker.submit(order)).rejects.toThrow('market orders');
    expect(signed).not.toHaveBeenCalled();
  });

  it.each([
    ['單向持倉開多', 'long', 'BUYSELL', 'BUY', 'BOTH', undefined],
    ['單向持倉平多', 'long', 'BUYSELL', 'SELL', 'BOTH', true],
    ['單向持倉開空', 'short', 'BUYSELL', 'SELL', 'BOTH', undefined],
    ['單向持倉平空', 'short', 'BUYSELL', 'BUY', 'BOTH', true],
    ['雙向持倉平多', 'long', 'OPENCLOSE', 'SELL', 'LONG', undefined],
    ['雙向持倉平空', 'short', 'OPENCLOSE', 'BUY', 'SHORT', undefined],
  ] as const)(
    '%s時帶正確的持倉方向，單向平倉只減倉',
    async (_, direction, mode, side, positionSide, reduceOnly) => {
      const { broker, signed } = createBroker({ direction, mode });

      await broker.submit(submitted({ side }));

      expect(signed.mock.calls[0][3]?.body).toEqual({
        clientOrderId: 'c1',
        positionSide,
        side,
        size: '0.5',
        symbol: 'BTC_USDT_PERP',
        type: 'MARKET_QTY',
        ...(reduceOnly && { reduceOnly }),
      });
    },
  );

  it('收單後等到成交才帶回，手續費一律是支出', async () => {
    const { broker, signed } = createBroker();
    signed
      .mockImplementationOnce(() => Promise.resolve({}))
      .mockImplementationOnce(() =>
        Promise.reject(new PionexApiError('TRADE_ORDER_NOT_FOUND', 'not yet')),
      );
    const order = submitted();

    await expect(broker.submit(order)).resolves.toEqual([
      expect.objectContaining({ fee: 0.025, id: 'pionex:1', size: 0.5 }),
    ]);
    expect(order).toMatchObject({ filledSize: 0.5, status: 'filled' });
  });

  it('等不到成交時留著掛單狀態，交給定期對帳', async () => {
    const { broker, exchange } = createBroker();
    Object.assign(exchange, { filledSize: '0', status: 'OPEN' });
    const order = submitted();

    await expect(broker.submit(order)).resolves.toEqual([]);
    expect(order.status).toBe('open');
  });

  it('只減倉的單被交易所縮量後全部成交，視為成交', async () => {
    const { broker, exchange } = createBroker();
    Object.assign(exchange, { filledSize: '0.3', size: '0.3' });

    await expect(
      broker.sync(submitted(), new Set(['pionex:1'])),
    ).resolves.toMatchObject({ fills: [], order: { status: 'filled' } });
  });

  it('淨持倉只算這個交易對；雙向持倉只算自己的方向', async () => {
    const rows = [
      { netSize: '0.5', positionSide: 'LONG', symbol: 'BTC_USDT_PERP' },
      { netSize: '-0.2', positionSide: 'SHORT', symbol: 'BTC_USDT_PERP' },
      { netSize: '9', positionSide: 'LONG', symbol: 'ETH_USDT_PERP' },
    ];
    const hedge = createBroker({ direction: 'short', mode: 'OPENCLOSE' });
    hedge.positions.push(...rows);
    await expect(hedge.broker.position()).resolves.toBe(-0.2);

    const oneWay = createBroker();
    oneWay.positions.push({ ...rows[0], positionSide: 'BOTH' }, rows[2]);
    await expect(oneWay.broker.position()).resolves.toBe(0.5);
  });
});
