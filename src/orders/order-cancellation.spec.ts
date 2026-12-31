import { cancellableUntilOf } from './order-cancellation.js';

const NOW = new Date('2026-12-24T01:00:00Z');

const reservation = {
  createdAt: new Date('2026-12-24T00:30:00Z'),
  fireAt: new Date('2026-12-24T06:30:00Z'),
  firedAt: null,
  heldModifierStock: null,
  heldOfferStock: null,
  mode: 'pickup',
  orderStatus: 'OrderProcessing',
  paymentDate: new Date('2026-12-24T00:30:00Z'),
  paymentMethod: 'Credit',
  pickupTime: new Date('2026-12-24T07:00:00Z'),
  prepaidPlanId: null,
  total: '100.00',
} as const;

const untilOf = (
  changes: Partial<Parameters<typeof cancellableUntilOf>[0]> = {},
  now = NOW,
) => cancellableUntilOf({ ...reservation, ...changes }, now)?.toISOString();

describe('cancellableUntilOf', () => {
  it('預約自取可以取消到開始製作前 5 分鐘', () => {
    expect(untilOf()).toBe('2026-12-24T06:25:00.000Z');
    expect(untilOf({}, new Date('2026-12-24T06:24:59Z'))).toBe(
      '2026-12-24T06:25:00.000Z',
    );
  });

  it('線上付款還沒付時可以取消到付款期限，付現的不行', () => {
    const unpaid = {
      mode: 'dineIn',
      orderStatus: 'OrderPaymentDue',
      paymentDate: null,
      pickupTime: null,
    } as const;

    expect(untilOf(unpaid)).toBe('2026-12-24T01:30:00.000Z');
    expect(untilOf(unpaid, new Date('2026-12-24T01:30:00Z'))).toBeUndefined();
    expect(untilOf({ ...unpaid, paymentMethod: 'Cash' })).toBeUndefined();
  });

  it('到了截止時間就不能取消', () => {
    expect(untilOf({}, new Date('2026-12-24T06:25:00Z'))).toBeUndefined();
  });

  it.each([
    ['已開始製作', { firedAt: NOW }],
    ['沒有排定開始製作的時間', { fireAt: null }],
    ['不是線上自取', { mode: 'counter' }],
    ['沒有預約取餐時間', { pickupTime: null }],
    ['已可取餐', { orderStatus: 'OrderPickupAvailable' }],
    ['已退款', { orderStatus: 'OrderReturned' }],
    ['付款方式要由門市退款', { paymentMethod: 'TWQR' }],
    ['購買預購券', { prepaidPlanId: 'plan' }],
  ] as const)('%s的訂單不能自行取消', (_, changes) => {
    expect(untilOf(changes)).toBeUndefined();
  });

  it('全部用預購券或優惠抵掉的訂單沒有款項要退，不看付款方式', () => {
    expect(untilOf({ paymentMethod: 'Jkopay', total: '0.00' })).toBe(
      '2026-12-24T06:25:00.000Z',
    );
  });

  it('截止時間落在綠界自動關帳時段時，提前到關帳開始', () => {
    const fireAt = new Date('2026-12-24T12:30:00Z');

    expect(untilOf({ fireAt })).toBe('2026-12-24T12:15:00.000Z');
    expect(untilOf({ fireAt, total: '0.00' })).toBe('2026-12-24T12:25:00.000Z');
  });
});
