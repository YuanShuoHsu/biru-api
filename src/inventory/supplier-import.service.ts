import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';

import type {
  ImportResultDto,
  ImportRowResultDto,
} from '../common/dto/csv-import.dto.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { diffAuditRows } from '../common/utils/audit-diff.js';
import {
  AUDIT_IGNORED_COLUMNS,
  resolveAuditLabels,
  resolveChangeLabels,
} from '../common/utils/audit-resources.js';
import {
  importResult,
  importRowError,
  validateCsvRows,
  type CsvRecord,
} from '../common/utils/csv-import.js';
import { auditLog } from '../db/schema/audit.js';
import { supplier, type Supplier } from '../db/schema/inventory.js';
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
  'url',
  'note',
] as const;

const toPlain = ({ leadDays, uniformInvoice, ...record }: CsvRecord) => ({
  ...Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, value || null]),
  ),
  ...(leadDays !== undefined && {
    leadDays: /^-?\d+$/.test(leadDays) ? Number(leadDays) : leadDays || null,
  }),
  ...(uniformInvoice && {
    uniformInvoice: ['true', 'false'].includes(uniformInvoice.toLowerCase())
      ? uniformInvoice.toLowerCase() === 'true'
      : uniformInvoice,
  }),
});

type Actor = { id: string; name: string; email: string };

type PlannedRow = ImportRowResultDto & {
  data: CreateSupplierDto | null;
  existing?: Supplier;
};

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
      actor: Actor;
    },
  ): Promise<ImportResultDto> {
    const [rows, suppliers] = await Promise.all([
      validateCsvRows(file, CreateSupplierDto, toPlain),
      this.db
        .select()
        .from(supplier)
        .where(eq(supplier.organizationId, organizationId)),
    ]);

    const seen = new Set<string>();
    const planned = rows.map(({ row, data, errors }): PlannedRow => {
      if (!data) return { row, action: 'error', errors, data };

      const matches = suppliers.filter(({ name }) => name === data.name);
      const duplicated = seen.has(data.name);
      seen.add(data.name);
      if (duplicated || matches.length > 1)
        return {
          row,
          action: 'error',
          errors: [
            importRowError(
              duplicated ? 'importNameDuplicated' : 'importNameAmbiguous',
              'name',
            ),
          ],
          data,
        };

      return {
        row,
        action: matches.length ? 'update' : 'create',
        errors: [],
        data,
        existing: matches[0],
      };
    });

    if (
      (!options.canCreate &&
        planned.some(({ action }) => action === 'create')) ||
      (!options.canUpdate && planned.some(({ action }) => action === 'update'))
    )
      throw accessForbiddenError();

    const result = importResult(
      planned.map(({ row, action, errors }) => ({ row, action, errors })),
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

        const changes = diffAuditRows(
          existing,
          after,
          AUDIT_IGNORED_COLUMNS.supplier,
        );
        if (!Object.keys(changes).length) continue;

        const [labels, [changeLabels]] = await Promise.all([
          resolveAuditLabels(tx, 'supplier', new Map([[after.id, after]])),
          resolveChangeLabels(tx, [{ scope: 'supplier', changes }]),
        ]);

        await tx.insert(auditLog).values({
          id: randomUUID(),
          actorId: options.actor.id,
          actorName: options.actor.name,
          actorEmail: options.actor.email,
          organizationId,
          resource: 'supplier',
          resourceId: after.id,
          ...labels.get(after.id),
          action: existing ? 'update' : 'create',
          changes,
          changeLabels,
        });
      }
    });

    return result;
  }
}
