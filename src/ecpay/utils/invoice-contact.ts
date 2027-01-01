import { and, inArray, isNull, or, sql } from 'drizzle-orm';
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

export const isInvoiceContactMissing = () =>
  and(
    sql`coalesce(${invoice.email}, '') = ''`,
    sql`coalesce(${order.customer} ->> 'email', '') = ''`,
    sql`coalesce(${order.customer} ->> 'telephone', '') !~ '[0-9]'`,
    or(
      sql`coalesce(${organization.telephone}, '') !~ '[0-9]'`,
      and(
        isNull(invoice.deemedSaleAmount),
        inArray(order.paymentMethod, [...CHECKOUT_PAYMENT_METHODS]),
      ),
    ),
  )!;
