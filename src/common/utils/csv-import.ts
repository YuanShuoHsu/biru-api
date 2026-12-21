import { randomUUID } from 'crypto';

import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validate } from 'class-validator';

import { auditLog, type AuditResource } from '../../db/schema/audit.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import type {
  ImportRowErrorDto,
  ImportRowResultDto,
} from '../dto/csv-import.dto.js';

import { accessForbiddenError } from './access-forbidden-error.js';
import { diffAuditRows, type AuditRow } from './audit-diff.js';
import {
  AUDIT_IGNORED_COLUMNS,
  resolveAuditLabels,
  resolveChangeLabels,
} from './audit-resources.js';

import { parseCsv } from './csv.js';
import {
  importBadRequestError,
  importMessage,
  type ImportErrorCode,
} from './import-errors.js';

export type CsvRecord = Record<string, string>;

export type ValidatedCsvRow<T> = {
  row: number;
  record?: CsvRecord;
  data: T | null;
  errors: ImportRowErrorDto[];
};

export const importRowError = (
  code: ImportErrorCode,
  column?: string,
): ImportRowErrorDto => ({
  column,
  code,
  message: importMessage(code, { column }),
});

// https://encoding.spec.whatwg.org/#interface-textdecoder
const decodeUtf8 = (buffer: Buffer) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw importBadRequestError('importFileNotUtf8');
  }
};

// 選項要與全域 ValidationPipe 相同，匯入的驗證規則才會與逐筆新增一致
export const validateCsvRows = async <T extends object>(
  buffer: Buffer,
  dto: ClassConstructor<T>,
  toPlain: (record: CsvRecord) => object,
): Promise<ValidatedCsvRow<T>[]> => {
  const [header, ...rows] = parseCsv(decodeUtf8(buffer)) ?? [];
  if (
    !header ||
    header.some((column) => !column.trim()) ||
    new Set(header).size !== header.length
  )
    throw importBadRequestError('importFileMalformed');

  const results = await Promise.all(
    rows.map(async (cells, index): Promise<ValidatedCsvRow<T> | null> => {
      const row = index + 2;
      if (cells.every((cell) => !cell.trim())) return null;
      if (cells.length !== header.length)
        return {
          row,
          data: null,
          errors: [importRowError('importColumnCountMismatch')],
        };

      const record = Object.fromEntries(
        header.map((key, i) => [key, cells[i]]),
      );
      const data = plainToInstance(dto, toPlain(record));
      const errors = await validate(data, {
        forbidNonWhitelisted: true,
        whitelist: true,
      });

      return errors.length
        ? {
            row,
            record,
            data: null,
            errors: errors.map(({ property }) =>
              importRowError('importValueInvalid', property),
            ),
          }
        : { row, record, data, errors: [] };
    }),
  );

  return results.filter((result) => result !== null);
};

export const importResult = (
  rows: ImportRowResultDto[],
  dryRun: boolean | undefined,
) => {
  if (!dryRun && rows.some(({ errors }) => errors.length))
    throw importBadRequestError('importRowsInvalid', { rows });

  return { rows };
};

export const csvInteger = (value: string) =>
  /^-?\d+$/.test(value) ? Number(value) : value || null;

export const csvBoolean = (value: string) =>
  ['true', 'false'].includes(value.toLowerCase())
    ? value.toLowerCase() === 'true'
    : value;

export type ImportActor = { id: string; name: string; email: string };

export type PlannedImportRow<T, E> = ValidatedCsvRow<T> &
  ImportRowResultDto & { existing?: E };

export const planImportRows = <T, E>(
  rows: ValidatedCsvRow<T>[],
  existingRows: E[],
  name: {
    column: string;
    data: (data: T) => string;
    existing: (row: E) => string;
  },
  {
    canCreate,
    canUpdate,
    rowErrors,
  }: {
    canCreate: boolean;
    canUpdate: boolean;
    rowErrors?: (
      row: ValidatedCsvRow<T> & { data: T },
      existing: E | undefined,
    ) => ImportRowErrorDto[];
  },
): PlannedImportRow<T, E>[] => {
  const seen = new Set<string>();
  const planned = rows.map((row): PlannedImportRow<T, E> => {
    const { data } = row;
    if (!data) return { ...row, action: 'error' };

    const key = name.data(data);
    const matches = existingRows.filter(
      (existing) => name.existing(existing) === key,
    );
    const duplicated = seen.has(key);
    seen.add(key);
    if (duplicated || matches.length > 1)
      return {
        ...row,
        action: 'error',
        errors: [
          importRowError(
            duplicated ? 'importNameDuplicated' : 'importNameAmbiguous',
            name.column,
          ),
        ],
      };

    const [existing] = matches;
    const errors = rowErrors?.({ ...row, data }, existing) ?? [];

    return {
      ...row,
      action: errors.length ? 'error' : existing ? 'update' : 'create',
      errors,
      existing,
    };
  });

  if (
    (!canCreate && planned.some(({ action }) => action === 'create')) ||
    (!canUpdate && planned.some(({ action }) => action === 'update'))
  )
    throw accessForbiddenError();

  return planned;
};

export const insertImportAudit = async (
  tx: Pick<DrizzleDB, 'select' | 'insert'>,
  resource: AuditResource,
  organizationId: string,
  actor: ImportActor,
  existing: AuditRow | undefined,
  after: AuditRow & { id: string },
) => {
  const changes = diffAuditRows(
    existing,
    after,
    AUDIT_IGNORED_COLUMNS[resource],
  );
  if (!Object.keys(changes).length) return;

  const [labels, [changeLabels]] = await Promise.all([
    resolveAuditLabels(tx, resource, new Map([[after.id, after]])),
    resolveChangeLabels(tx, [{ scope: resource, changes }]),
  ]);

  await tx.insert(auditLog).values({
    id: randomUUID(),
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    organizationId,
    resource,
    resourceId: after.id,
    ...labels.get(after.id),
    action: existing ? 'update' : 'create',
    changes,
    changeLabels,
  });
};
