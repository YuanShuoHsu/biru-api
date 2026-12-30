import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';

import type { ImportResultDto } from '../common/dto/csv-import.dto.js';
import {
  csvBoolean,
  csvInteger,
  importResult,
  insertImportAudit,
  planImportRows,
  validateCsvRows,
  type CsvRecord,
  type ImportActor,
} from '../common/utils/csv-import.js';
import { supplier } from '../db/schema/inventory.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { toCsv } from '../reports/report-csv.service.js';

import { CreateSupplierDto } from './dto/create-supplier.dto.js';
import { notFoundError } from './inventory-errors.js';

export const SUPPLIER_IMPORT_COLUMNS = [
  'name',
  'telephone',
  'email',
  'leadDays',
  'uniformInvoice',
  'taxId',
  'paymentTerms',
  'paymentTermDays',
  'url',
  'note',
] as const;

const toPlain = ({
  leadDays,
  paymentTermDays,
  uniformInvoice,
  ...record
}: CsvRecord) => ({
  ...Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, value || null]),
  ),
  ...(leadDays !== undefined && { leadDays: csvInteger(leadDays) }),
  ...(paymentTermDays !== undefined && {
    paymentTermDays: csvInteger(paymentTermDays),
  }),
  ...(uniformInvoice && { uniformInvoice: csvBoolean(uniformInvoice) }),
});

@Injectable()
export class SupplierImportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  template(): string {
    return toCsv([
      [...SUPPLIER_IMPORT_COLUMNS],
      [
        '全國食材廣場',
        '02-2345-6789',
        'order@example.com',
        3,
        'true',
        null,
        'monthEnd',
        30,
        'https://www.cross-country.com.tw',
        '月結',
      ],
    ]);
  }

  async import(
    organizationId: string,
    file: Buffer,
    options: {
      dryRun?: boolean;
      canCreate: boolean;
      canUpdate: boolean;
      actor: ImportActor;
    },
  ): Promise<ImportResultDto> {
    const [rows, suppliers] = await Promise.all([
      validateCsvRows(file, CreateSupplierDto, toPlain),
      this.db
        .select()
        .from(supplier)
        .where(eq(supplier.organizationId, organizationId)),
    ]);

    const planned = planImportRows(
      rows,
      suppliers,
      {
        column: 'name',
        data: ({ name }) => name,
        existing: ({ name }) => name,
      },
      options,
    );

    const result = importResult(
      planned.map(({ row, action, errors, name }) => ({
        row,
        action,
        errors,
        name,
      })),
      options.dryRun,
    );
    if (options.dryRun) return result;

    await this.db.transaction(async (tx) => {
      for (const { data, existing } of planned) {
        if (!data) continue;
        const { ingredientIds: _, ...values } = data;

        const [after] = existing
          ? await tx
              .update(supplier)
              .set({
                ...Object.fromEntries(
                  Object.entries(values).filter(([, value]) => value !== null),
                ),
                updatedAt: new Date(),
              })
              .where(eq(supplier.id, existing.id))
              .returning()
          : await tx
              .insert(supplier)
              .values({ ...values, id: randomUUID(), organizationId })
              .returning();
        if (!after) throw notFoundError('supplierNotFound');

        await insertImportAudit(
          tx,
          { resource: 'supplier', id: after.id },
          organizationId,
          options.actor,
          existing,
          after,
        );
      }
    });

    return result;
  }
}
