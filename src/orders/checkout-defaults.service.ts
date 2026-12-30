import { Inject, Injectable } from '@nestjs/common';

import { and, desc, eq, gt, isNull } from 'drizzle-orm';

import { invoice, type Invoice } from '../db/schema/invoices.js';
import { isCheckoutPaymentMethod, order } from '../db/schema/orders.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  CheckoutDefaultsDto,
  CheckoutDefaultsInvoiceDto,
} from './dto/checkout-defaults.dto.js';

type InvoiceChoice = Pick<
  Invoice,
  | 'carrierNum'
  | 'carrierType'
  | 'customerAddr'
  | 'customerIdentifier'
  | 'customerName'
  | 'donateCode'
  | 'type'
>;

const toInvoiceDefaults = ({
  carrierNum,
  carrierType,
  customerAddr,
  customerIdentifier,
  customerName,
  donateCode,
  type,
}: InvoiceChoice): CheckoutDefaultsInvoiceDto | null => {
  if (type === 'company')
    return customerAddr && customerIdentifier && customerName
      ? { customerAddr, customerIdentifier, customerName, type }
      : null;

  if (type === 'donate') return donateCode ? { donateCode, type } : null;

  return carrierNum &&
    (carrierType === 'mobile' || carrierType === 'certificate')
    ? { carrierNum, carrierType, type }
    : { type };
};

@Injectable()
export class CheckoutDefaultsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findForUser(userId: string): Promise<CheckoutDefaultsDto> {
    const [last] = await this.db
      .select({
        invoice: {
          carrierNum: invoice.carrierNum,
          carrierType: invoice.carrierType,
          customerAddr: invoice.customerAddr,
          customerIdentifier: invoice.customerIdentifier,
          customerName: invoice.customerName,
          donateCode: invoice.donateCode,
          type: invoice.type,
        },
        payment: order.paymentMethod,
      })
      .from(order)
      .innerJoin(
        invoice,
        and(eq(invoice.orderId, order.id), isNull(invoice.deemedSaleAmount)),
      )
      .where(
        and(
          eq(order.userId, userId),
          // 平板上的發票資料可能是同行的人填的，不能帶進會員自己的結帳頁
          isNull(order.tabletDeviceId),
          gt(order.total, '0'),
        ),
      )
      .orderBy(desc(order.createdAt), desc(invoice.createdAt))
      .limit(1);

    return {
      invoice: last ? toInvoiceDefaults(last.invoice) : null,
      payment:
        last && isCheckoutPaymentMethod(last.payment) ? last.payment : null,
    };
  }
}
