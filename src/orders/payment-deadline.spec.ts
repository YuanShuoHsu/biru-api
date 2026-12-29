import { paymentDeadlineOf } from './payment-deadline.js';

const CREATED_AT = new Date('2026-10-28T10:00:00+08:00');
const after = (minutes: number) =>
  new Date(CREATED_AT.getTime() + minutes * 60 * 1000);

describe('paymentDeadlineOf', () => {
  it('非預約訂單在建立後 60 分鐘內付款', () => {
    expect(paymentDeadlineOf(CREATED_AT, null)).toEqual(after(60));
  });

  it('自取訂單最晚在取餐前 15 分鐘付款', () => {
    expect(paymentDeadlineOf(CREATED_AT, after(45))).toEqual(after(30));
    expect(paymentDeadlineOf(CREATED_AT, after(24 * 60))).toEqual(after(60));
  });

  it('取餐時間很近時仍保留 10 分鐘付款', () => {
    expect(paymentDeadlineOf(CREATED_AT, after(20))).toEqual(after(10));
  });
});
