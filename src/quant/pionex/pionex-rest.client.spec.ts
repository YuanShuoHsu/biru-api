import { createHmac } from 'node:crypto';

import { buildSignedQuery, PionexRestClient } from './pionex-rest.client.js';

const credentials = { apiKey: 'key', apiSecret: 'secret' };

describe('PionexRestClient', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const respond = (body: string, status = 200) =>
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(body, { status })),
    );

  beforeEach(() => {
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    respond('{"result":true,"data":{}}');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('參數依字母排序並略過未填的', () => {
    expect(
      buildSignedQuery({ symbol: 'BTC_USDT', limit: 1, from: undefined }, 5),
    ).toBe('limit=1&symbol=BTC_USDT&timestamp=5');
  });

  it('簽章涵蓋方法、路徑、參數與送出的內容', async () => {
    await new PionexRestClient().signed(
      credentials,
      'POST',
      '/api/v1/trade/order',
      { body: { side: 'BUY' }, params: { symbol: 'BTC_USDT' } },
    );

    const path = '/api/v1/trade/order?symbol=BTC_USDT&timestamp=1700000000000';
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      `https://api.pionex.com${path}`,
      expect.objectContaining({
        body: '{"side":"BUY"}',
        headers: expect.objectContaining({
          'PIONEX-KEY': 'key',
          'PIONEX-SIGNATURE': createHmac('sha256', 'secret')
            .update(`POST${path}{"side":"BUY"}`)
            .digest('hex'),
        }),
        method: 'POST',
      }),
    );
  });

  it('超過 2^53 的單號原樣保留', async () => {
    respond('{"result":true,"data":{"orderId":12345678901234567890,"size":1}}');

    await expect(
      new PionexRestClient().get('/api/v1/trade/order'),
    ).resolves.toEqual({ orderId: '12345678901234567890', size: 1 });
  });

  it('交易所拒絕時帶出代碼與訊息', async () => {
    respond('{"result":false,"code":"TRADE_REJECTED","message":"no balance"}');

    await expect(
      new PionexRestClient().get('/api/v1/trade/order'),
    ).rejects.toMatchObject({ code: 'TRADE_REJECTED', message: 'no balance' });
  });

  it('1.1 秒內最多送出 10 個權重，其餘排隊', async () => {
    const client = new PionexRestClient();
    const requests = Array.from({ length: 11 }, () => client.get('/x'));

    await vi.advanceTimersByTimeAsync(1099);
    expect(fetchMock).toHaveBeenCalledTimes(10);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(11);
    await Promise.all(requests);
  });

  it('被限流後 60 秒內不再送出任何請求', async () => {
    const client = new PionexRestClient();
    respond('', 429);
    await expect(client.get('/x')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });

    respond('{"result":true,"data":{}}');
    const next = client.get('/x');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(next).resolves.toEqual({});
  });
});
