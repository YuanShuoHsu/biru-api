import type { QuantBotType } from '../../dto/quant-bot.dto.js';
import type { QuantCandleDto } from '../../dto/quant-market.dto.js';
import { SpotAccount } from '../account.js';
import { type FuturesBacktestMarket, runBacktest } from '../backtest.js';
import { BotSession } from '../bot-session.js';
import { SimulatedBroker } from '../simulated-broker.js';
import type { SymbolSpec } from '../types.js';

import type { AiAdvisor, AiDecision } from './ai.strategy.js';
import { createStrategy } from './index.js';

const spec: SymbolSpec = {
  amountPrecision: 2,
  base: 'BTC',
  maxTradeSize: 10_000,
  minAmount: 5,
  minTradeSize: 0.0001,
  pricePrecision: 2,
  quote: 'USDT',
  sizePrecision: 4,
  symbol: 'BTC_USDT',
};

const HOUR_MS = 60 * 60 * 1000;

const candlesOf = (...closes: number[]): QuantCandleDto[] =>
  closes.map((close, index) => {
    const open = closes[index - 1] ?? close;
    return {
      close,
      high: Math.max(open, close),
      low: Math.min(open, close),
      open,
      time: index * HOUR_MS,
      volume: 1,
    };
  });

const futures = (
  fundingRates: FuturesBacktestMarket['fundingRates'] = [],
): FuturesBacktestMarket => ({
  fundingRates,
  liquidationFeeRate: 0.01,
  riskTiers: [
    { maintMarginRatio: 0.005, notionalLimit: 1_000_000, quickDeduction: 0 },
  ],
});

const run = (
  type: QuantBotType,
  config: object,
  closes: number[],
  extras: Partial<Parameters<typeof runBacktest>[0]> = {},
) =>
  runBacktest({
    candles: candlesOf(...closes),
    config,
    interval: '60M',
    investment: 1000,
    spec,
    type,
    ...extras,
  });

const tradesOf = ({ fills, orders }: Awaited<ReturnType<typeof runBacktest>>) =>
  fills.map(({ orderId, price, side }) => [
    orders.find(({ id }) => id === orderId)?.tag,
    side,
    price,
  ]);

describe('網格', () => {
  const grid = {
    bottom: 80,
    closeModel: 'TO_QUOTE',
    gridType: 'arithmetic',
    row: 4,
    top: 120,
  };

  it('跌一格買進、漲回一格賣出，賣出的數量扣掉買進手續費', async () => {
    const result = await run('grid', grid, [100, 90, 100]);

    expect(tradesOf(result)).toEqual([
      ['grid:open', 'BUY', 100],
      ['grid:1', 'BUY', 90],
      ['grid:2', 'SELL', 100],
    ]);
    const [, bought, sold] = result.fills;
    expect(sold.size).toBeLessThanOrEqual(bought.size - bought.fee);
    expect(result.pnl).toBeGreaterThan(0);
  });

  it('投入金額足以掛滿所有格線，沒有掛單被資金上限擋下', async () => {
    const { events } = await run('grid', grid, [100]);

    expect(events.filter(({ kind }) => kind === 'order_skipped')).toEqual([]);
  });

  it('跌破停損價時賣掉全部部位並停止，之後不再交易', async () => {
    const result = await run(
      'grid',
      { ...grid, lossStop: { type: 'price', value: 75 } },
      [100, 70, 120],
    );

    expect(result.stoppedReason).toBe('loss_stop');
    expect(tradesOf(result).at(-1)).toEqual(['grid:close', 'SELL', 70]);
    expect(result.equity).toHaveLength(2);
    expect(result.orders.some(({ status }) => status === 'open')).toBe(false);
  });

  it('設定觸發價時，到價前不進場', async () => {
    const config = { ...grid, trigger: { direction: 'below', price: 95 } };

    expect((await run('grid', config, [100, 98])).tradeCount).toBe(0);
    expect((await run('grid', config, [100, 94])).tradeCount).toBeGreaterThan(
      0,
    );
  });
});

describe('合約網格', () => {
  const grid = {
    bottom: 80,
    gridType: 'arithmetic',
    leverage: 2,
    row: 4,
    top: 120,
  };

  it.each([
    ['做多', 'long', 'BUY', [100, 60]],
    ['做空', 'short', 'SELL', [100, 140]],
  ] as const)(
    '%s先開倉，觸及停損價時平掉全部部位並停止',
    async (_, trend, side, closes) => {
      const value = trend === 'long' ? 70 : 130;
      const result = await run(
        'futures_grid',
        { ...grid, lossStop: { type: 'price', value }, trend },
        [...closes],
        { futures: futures() },
      );

      expect(tradesOf(result)[0]).toEqual(['grid:open', side, 100]);
      expect(result.stoppedReason).toBe('loss_stop');
      const position = result.fills.reduce(
        (sum, fill) => sum + (fill.side === 'BUY' ? fill.size : -fill.size),
        0,
      );
      expect(position).toBeCloseTo(0);
    },
  );

  it('中性網格不先開倉', async () => {
    const result = await run(
      'futures_grid',
      { ...grid, trend: 'no_trend' },
      [100, 90],
      { futures: futures() },
    );

    expect(tradesOf(result)).toEqual([['grid:1', 'BUY', 90]]);
  });
});

describe('DCA', () => {
  const dca = {
    baseOrderAmount: 100,
    maxSafetyOrders: 2,
    priceDeviation: 10,
    safetyOrderAmount: 100,
    stepScale: 1,
    takeProfit: 5,
    volumeScale: 2,
  };

  it('逐次加碼到上限為止，均價止盈後開下一輪', async () => {
    const result = await run('dca', dca, [100, 90, 80, 100]);

    expect(tradesOf(result)).toEqual([
      ['dca:1:base', 'BUY', 100],
      ['dca:1:safety-1', 'BUY', 90],
      ['dca:1:safety-2', 'BUY', 80],
      ['dca:1:tp', 'SELL', expect.any(Number)],
      ['dca:2:base', 'BUY', expect.any(Number)],
    ]);
    const spent = result.fills
      .slice(0, 3)
      .reduce((sum, { price, size }) => sum + price * size, 0);
    expect(spent).toBeCloseTo(400, 1);
    expect(result.fills[3].price).toBeCloseTo(
      (spent /
        result.fills.slice(0, 3).reduce((s, f) => s + f.size - f.fee, 0)) *
        1.05,
      1,
    );
  });

  it('觸及停損時撤掉加碼單、賣出全部並停止', async () => {
    const result = await run('dca', { ...dca, stopLoss: 5 }, [100, 94, 60]);

    expect(result.stoppedReason).toBe('stop_loss');
    expect(tradesOf(result)).toEqual([
      ['dca:1:base', 'BUY', 100],
      ['dca:1:sl', 'SELL', 94],
    ]);
  });

  it('做空時加碼與止盈的方向相反', async () => {
    const result = await run(
      'dca',
      { ...dca, futures: { direction: 'short', leverage: 2 } },
      [100, 111, 90],
      { futures: futures() },
    );

    expect(tradesOf(result).slice(0, 3)).toEqual([
      ['dca:1:base', 'SELL', 100],
      ['dca:1:safety-1', 'SELL', 110],
      ['dca:1:tp', 'BUY', expect.any(Number)],
    ]);
    expect(result.pnl).toBeGreaterThan(0);
  });
});

describe('合約的強平與資金費', () => {
  const config = {
    baseOrderAmount: 9000,
    futures: { direction: 'long', leverage: 10 },
    maxSafetyOrders: 0,
    priceDeviation: 1,
    safetyOrderAmount: 1,
    stepScale: 1,
    takeProfit: 50,
    volumeScale: 1,
  };

  it('跌破強平價時停止，虧損不超過投入的保證金', async () => {
    const result = await run('dca', config, [100, 50, 200], {
      futures: futures(),
    });

    expect(result.stoppedReason).toBe('liquidated');
    expect(tradesOf(result).at(-1)?.[0]).toBe('liquidation');
    expect(result.pnl).toBeLessThan(-900);
    expect(result.pnl).toBeGreaterThanOrEqual(-1000);
  });

  it('持倉期間結算的資金費計入損益', async () => {
    const closes = [100, 100, 100];
    const without = await run('dca', config, closes, { futures: futures() });
    const withFunding = await run('dca', config, closes, {
      futures: futures([{ rate: 0.001, time: HOUR_MS }]),
    });

    expect(withFunding.pnl - without.pnl).toBeCloseTo(-9);
  });
});

describe('指標', () => {
  const config = {
    entry: [{ band: 'upper', kind: 'bollinger', period: 3, stdDev: 1 }],
    exit: [],
    interval: '60M',
    orderAmount: 100,
  };

  it('進場條件成立才買進，持倉中不重複買，出場條件成立就賣出', async () => {
    const result = await run(
      'indicator',
      {
        ...config,
        exit: [{ band: 'lower', kind: 'bollinger', period: 3, stdDev: 1 }],
      },
      [100, 100, 100, 110, 125, 90],
    );

    expect(tradesOf(result)).toEqual([
      ['indicator:entry', 'BUY', 110],
      ['indicator:exit_signal', 'SELL', 90],
    ]);
  });

  it.each([
    ['停利', { takeProfit: 10 }, 122, 'indicator:take_profit'],
    ['停損', { stopLoss: 10 }, 98, 'indicator:stop_loss'],
  ])('觸及%s就全部賣出', async (_, limits, price, tag) => {
    const result = await run('indicator', { ...config, ...limits }, [
      100,
      100,
      100,
      110,
      price,
    ]);

    expect(tradesOf(result).slice(0, 2)).toEqual([
      ['indicator:entry', 'BUY', 110],
      [tag, 'SELL', price],
    ]);
  });
});

const openDecision = (overrides: Partial<AiDecision> = {}): AiDecision => ({
  action: 'open',
  amount: 100,
  closeRatio: 0,
  confidence: 0.9,
  reasoning: '測試',
  ...overrides,
});

const advisorOf = (...decisions: (AiDecision | null)[]): AiAdvisor => ({
  decide: vi.fn(() =>
    Promise.resolve({
      cost: 0,
      decision: decisions.shift() ?? null,
      model: 'test',
      refusal: 'refused',
      usage: { input: 0, output: 0 },
    }),
  ),
  inline: true,
  monthCost: () => Promise.resolve(0),
});

describe('AI', () => {
  const config = { interval: '60M', maxOrderAmount: 200, source: 'claude_api' };

  it('下單金額不超過單筆上限與剩餘資金', async () => {
    const result = await run('ai', config, [100, 100, 100], {
      aiAdvisor: advisorOf(
        openDecision({ amount: 10_000 }),
        openDecision({ amount: 10_000 }),
      ),
      investment: 300,
    });

    expect(result.fills.map(({ price, size }) => price * size)).toEqual([
      200, 100,
    ]);
  });

  it('依比例平倉，比例超過 1 時也只平掉現有部位', async () => {
    const result = await run('ai', config, [100, 100, 100], {
      aiAdvisor: advisorOf(
        openDecision(),
        openDecision({ action: 'close', closeRatio: 5 }),
      ),
    });

    const [bought, sold] = result.fills;
    expect(sold.side).toBe('SELL');
    expect(sold.size).toBeLessThanOrEqual(bought.size - bought.fee);
    expect(sold.size).toBeCloseTo(bought.size - bought.fee, 3);
  });

  it('觀望、拒答，以及沒有部位可平時都不下單', async () => {
    const result = await run('ai', config, [100, 100, 100], {
      aiAdvisor: advisorOf(
        openDecision({ action: 'hold' }),
        null,
        openDecision({ action: 'close', closeRatio: 1 }),
      ),
    });

    expect(result.orders).toEqual([]);
    expect(
      result.events.map(({ kind, payload }) => [kind, payload?.skipReason]),
    ).toEqual([
      ['ai_decision', undefined],
      ['ai_refusal', undefined],
      ['ai_decision', 'no_position'],
    ]);
  });

  it('不等 AI 判斷，價格觸及停損就出場', async () => {
    const result = await run('ai', { ...config, stopLoss: 5 }, [100, 100, 90], {
      aiAdvisor: advisorOf(openDecision()),
    });

    expect(tradesOf(result)).toEqual([
      ['ai:open', 'BUY', 100],
      ['ai:stop_loss', 'SELL', 90],
    ]);
  });

  it('本月費用到上限後暫停判斷，低於上限時恢復', async () => {
    const advisor = {
      ...advisorOf(openDecision({ action: 'hold' })),
      inline: false,
      monthCost: vi.fn().mockResolvedValueOnce(10).mockResolvedValue(0),
    };
    const setPaused = vi.fn().mockResolvedValue(undefined);
    const session = new BotSession({
      account: new SpotAccount(1000),
      broker: new SimulatedBroker(
        { averagePrice: () => Promise.resolve(100), lastPrice: () => 100 },
        () => 0,
      ),
      candles: () => Promise.resolve([]),
      config: { ...config, monthlyCostLimit: 10 },
      createStrategy: (context) => createStrategy('ai', context, { advisor }),
      fills: [],
      investment: 1000,
      now: () => 0,
      orders: [],
      spec,
      store: {
        insertFill: vi.fn(),
        insertFunding: vi.fn(),
        insertOrder: vi.fn(),
        log: vi.fn(),
        nextClientOrderId: () => Promise.resolve('c1'),
        setPaused,
        setStopped: vi.fn(),
        updateOrder: vi.fn(),
      },
    });
    const [candle] = candlesOf(100);

    await session.handleCandleClose(candle);
    await vi.waitFor(() =>
      expect(setPaused).toHaveBeenLastCalledWith('ai_cost_limit'),
    );
    expect(advisor.decide).not.toHaveBeenCalled();

    await session.handleCandleClose(candle);
    await vi.waitFor(() => expect(advisor.decide).toHaveBeenCalledTimes(1));
    expect(setPaused).toHaveBeenLastCalledWith(null);
  });
});

describe('Webhook', () => {
  const open = async () => {
    const session = new BotSession({
      account: new SpotAccount(150),
      broker: new SimulatedBroker(
        { averagePrice: () => Promise.resolve(100), lastPrice: () => 100 },
        () => 0,
      ),
      candles: () => Promise.resolve([]),
      config: { orderAmount: 100 },
      createStrategy: (context) => createStrategy('webhook', context),
      fills: [],
      investment: 150,
      now: () => 0,
      orders: [],
      spec,
      store: {
        insertFill: vi.fn(),
        insertFunding: vi.fn(),
        insertOrder: vi.fn(),
        log: vi.fn(),
        nextClientOrderId: () => Promise.resolve('c1'),
        setPaused: vi.fn(),
        setStopped: vi.fn(),
        updateOrder: vi.fn(),
      },
    });
    await session.handlePrice(100);

    return session;
  };

  it('買進不超過剩餘資金，賣出不超過持有的部位', async () => {
    const session = await open();

    await session.handleSignal({ action: 'buy' });
    expect(session.ledger.quoteBalance).toBe(50);
    await session.handleSignal({ action: 'buy', amount: 10_000 });
    expect(session.ledger.quoteBalance).toBe(0);

    await session.handleSignal({ action: 'sell', amount: 50 });
    expect(session.ledger.position).toBeCloseTo(1.5 * 0.9995 - 0.5);
    await session.handleSignal({ action: 'sell', amount: 10_000 });
    expect(session.ledger.position).toBeLessThan(spec.minTradeSize);
  });

  it('沒有部位時收到賣出訊號不會放空', async () => {
    const session = await open();

    await session.handleSignal({ action: 'sell' });
    await session.handleSignal({ action: 'close' });

    expect(session.ledger).toMatchObject({ position: 0, quoteBalance: 150 });
  });
});
