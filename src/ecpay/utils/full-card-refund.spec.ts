import type { QueryCreditDetailEcpayValueDto } from '../dto/query-credit-detail-ecpay.dto.js';

import {
  isAutoCaptureWindow,
  planFullCardRefund,
  refundableWithoutQueryAt,
} from './full-card-refund.js';

const detail = (
  status: string,
  clsamt: string,
  closeData: [status: string, amount: string][] | null = null,
): QueryCreditDetailEcpayValueDto => ({
  amount: '100',
  authtime: '2026/12/22 12:00:00',
  close_data:
    closeData?.map(([entryStatus, amount], index) => ({
      amount,
      datetime: '2026/12/22 12:00:00',
      sno: String(index),
      status: entryStatus,
    })) ?? null,
  clsamt,
  status,
  TradeID: '1',
});

describe('planFullCardRefund', () => {
  it.each([
    ['已授權時放棄', detail('已授權', '0'), ['N']],
    ['要關帳時先取消再放棄', detail('要關帳', '100'), ['E', 'N']],
    ['關帳取消後只剩放棄', detail('已授權', '0', [['操作取消', '100']]), ['N']],
    ['已關帳時退刷', detail('已關帳', '100', [['已關帳', '100']]), ['R']],
  ])('%s', (_, value, expected) => {
    expect(planFullCardRefund(value, 100)).toEqual(expected);
  });

  it.each([
    ['已取消', detail('已取消', '0', [['操作取消', '100']])],
    ['已關帳且已退到零', detail('已關帳', '0')],
    [
      '退刷尚待關帳，不當成要取消的請款',
      detail('要關帳', '0', [
        ['已關帳', '100'],
        ['要關帳', '-100'],
      ]),
    ],
  ])('已退回：%s', (_, value) => {
    expect(planFullCardRefund(value, 100)).toBe('refunded');
  });

  it.each([
    ['只退了一部分', detail('已關帳', '40')],
    ['要關帳但關帳金額不足', detail('要關帳', '0')],
    ['未授權', detail('未授權', '0')],
    ['關帳金額不是數字', detail('已關帳', '')],
  ])('無法判斷就不動作：%s', (_, value) => {
    expect(planFullCardRefund(value, 100)).toBe('unclear');
  });
});

describe('isAutoCaptureWindow', () => {
  it.each([
    ['2026-12-22T12:14:59Z', false],
    ['2026-12-22T12:15:00Z', true],
    ['2026-12-22T12:30:59Z', true],
    ['2026-12-22T12:31:00Z', false],
  ])('%s → %s', (now, expected) => {
    expect(isAutoCaptureWindow(new Date(now))).toBe(expected);
  });
});

describe('refundableWithoutQueryAt', () => {
  it('是付款隔日台北時間 06:00', () => {
    expect(
      new Date(
        refundableWithoutQueryAt(new Date('2026-12-22T15:59:00Z')),
      ).toISOString(),
    ).toBe('2026-12-22T22:00:00.000Z');
    expect(
      new Date(
        refundableWithoutQueryAt(new Date('2026-12-22T16:01:00Z')),
      ).toISOString(),
    ).toBe('2026-12-23T22:00:00.000Z');
  });
});
