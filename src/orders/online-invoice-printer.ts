import { and, eq } from 'drizzle-orm';

import { printer as printerTable } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { isOnline } from '../printers/printers.service.js';

import { conflictError } from './order-errors.js';

export const assertInvoicePrinterOnline = async (
  db: DrizzleDB,
  organizationId: string,
): Promise<void> => {
  const printer = await db.query.printer.findFirst({
    where: and(
      eq(printerTable.organizationId, organizationId),
      eq(printerTable.purpose, 'invoice'),
    ),
  });
  if (!printer) throw conflictError('invoicePrinterNotConfigured');
  if (!isOnline(printer)) throw conflictError('invoicePrinterOffline');
};
