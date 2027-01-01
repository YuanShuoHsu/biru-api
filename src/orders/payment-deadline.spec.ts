import { paymentDeadlineOf } from './payment-deadline.js';

const CREATED_AT = new Date('2026-10-28T10:00:00+08:00');
const after = (minutes: number) =>
  new Date(CREATED_AT.getTime() + minutes * 60 * 1000);

const deadlineOf = (
  pickupTime: Date | null,
  changes: Partial<Parameters<typeof paymentDeadlineOf>[0]> = {},
) =>
  paymentDeadlineOf({
    createdAt: CREATED_AT,
    heldModifierStock: null,
    heldOfferStock: null,
    paymentMethod: 'Credit',
    pickupTime,
    ...changes,
  });

describe('paymentDeadlineOf', () => {
  it('非預約訂單在建立後 60 分鐘內付款', () => {
    expect(deadlineOf(null)).toEqual(after(60));
  });

  it('自取訂單最晚在取餐前 15 分鐘付款', () => {
    expect(deadlineOf(after(45))).toEqual(after(30));
    expect(deadlineOf(after(24 * 60))).toEqual(after(60));
  });

  it('取餐時間很近時仍保留 10 分鐘付款', () => {
    expect(deadlineOf(after(20))).toEqual(after(10));
  });

  it('保留限量餐點或選項的線上付款訂單在 15 分鐘內付款', () => {
    for (const held of [
      { heldOfferStock: { latte: 1 } },
      { heldModifierStock: { oat: 1 } },
    ]) {
      expect(deadlineOf(null, held)).toEqual(after(15));
      expect(deadlineOf(after(24 * 60), held)).toEqual(after(15));
      expect(deadlineOf(after(20), held)).toEqual(after(10));
    }
  });

  it('付現的訂單要排隊付款，有限量餐點也維持 60 分鐘', () => {
    expect(
      deadlineOf(null, {
        heldOfferStock: { latte: 1 },
        paymentMethod: 'Cash',
      }),
    ).toEqual(after(60));
  });
});
