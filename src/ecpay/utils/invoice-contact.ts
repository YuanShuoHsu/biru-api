import { notInArray, sql } from 'drizzle-orm';
import { parsePhoneNumberFromString } from 'libphonenumber-js';

import { invoice } from '../../db/schema/invoices.js';
import {
  CHECKOUT_PAYMENT_METHODS,
  order,
  type OrderCustomerSnapshot,
} from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';

export const toLocalPhoneNumber = (
  telephone?: string | null,
): string | undefined => {
  if (!telephone) return undefined;

  const parsed = parsePhoneNumberFromString(telephone);

  return (
    (parsed?.formatNational() ?? telephone).replace(/\D/g, '') || undefined
  );
};

// https://developers.ecpay.com.tw/?p=7896
export const hasInvoiceContact = ({
  email,
  telephone,
}: Pick<OrderCustomerSnapshot, 'email' | 'telephone'>): boolean =>
  !!(email || toLocalPhoneNumber(telephone));

const isDelivery = notInArray(order.paymentMethod, [
  ...CHECKOUT_PAYMENT_METHODS,
]);

const hasStorePhone = sql`coalesce(${organization.telephone}, '') ~ '[0-9]'`;

export const invoiceContactProblem = sql<string | null>`case
  when coalesce(${invoice.email}, '') <> '' or coalesce(${order.customer} ->> 'email', '') <> '' then null
  when ${isDelivery} then
    case when ${hasStorePhone} then null
      else '門市沒有設定電話，到門市設定補上後會自動開立' end
  when ${invoice.deemedSaleAmount} is not null and ${hasStorePhone} then null
  when coalesce(${order.customer} ->> 'telephone', '') ~ '[0-9]' then null
  else '訂單沒有電子郵件和電話，補上其中一項後會自動開立' end`;
