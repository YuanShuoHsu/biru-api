// https://developers.ecpay.com.tw/9237
// https://developers.ecpay.com.tw/45919
// https://developers.ecpay.com.tw/2894.md

import {
  DAY_MS,
  platformMidnight,
  toPlatformTime,
} from '../../common/constants/timezone.js';

import { ECPAY_DO_ACTION } from '../dto/do-action-ecpay.dto.js';
import type { QueryCreditDetailEcpayValueDto } from '../dto/query-credit-detail-ecpay.dto.js';

export type EcpayDoAction =
  (typeof ECPAY_DO_ACTION)[keyof typeof ECPAY_DO_ACTION];

export type FullCardRefundPlan = EcpayDoAction[] | 'refunded' | 'unclear';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

const AUTO_CAPTURE_START_MINUTE = 20 * 60 + 15;
const AUTO_CAPTURE_END_MINUTE = 20 * 60 + 30;

const REFUNDABLE_FROM_HOUR = 6;

const cardTradeStatus = (value: QueryCreditDetailEcpayValueDto): string =>
  value.close_data?.findLast((entry) => Number(entry.amount) > 0)?.status ??
  value.status;

export const isCaptureCancelled = (
  value: QueryCreditDetailEcpayValueDto,
): boolean => cardTradeStatus(value) === '操作取消';

export const planFullCardRefund = (
  value: QueryCreditDetailEcpayValueDto,
  amount: number,
): FullCardRefundPlan => {
  const captured = Number.parseFloat(value.clsamt);
  if (!Number.isFinite(captured)) return 'unclear';

  if (value.status === '已取消') return captured <= 0 ? 'refunded' : 'unclear';

  switch (cardTradeStatus(value)) {
    case '已授權':
    case '操作取消':
      return [ECPAY_DO_ACTION.Abandon];

    case '要關帳':
      return captured >= amount
        ? [ECPAY_DO_ACTION.Cancel, ECPAY_DO_ACTION.Abandon]
        : 'unclear';

    case '已關帳':
      if (captured <= 0) return 'refunded';

      return captured >= amount ? [ECPAY_DO_ACTION.Refund] : 'unclear';

    default:
      return 'unclear';
  }
};

// https://developers.ecpay.com.tw/2885.md
export const isAutoCaptureWindow = (now: Date): boolean => {
  const local = toPlatformTime(now);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();

  return (
    minute >= AUTO_CAPTURE_START_MINUTE && minute <= AUTO_CAPTURE_END_MINUTE
  );
};

export const beforeAutoCapture = (at: Date): Date =>
  isAutoCaptureWindow(at)
    ? new Date(
        platformMidnight(at.getTime()) + AUTO_CAPTURE_START_MINUTE * MINUTE_MS,
      )
    : at;

// https://developers.ecpay.com.tw/9073
export const refundableWithoutQueryAt = (paidAt: Date): number =>
  platformMidnight(paidAt.getTime()) + DAY_MS + REFUNDABLE_FROM_HOUR * HOUR_MS;
