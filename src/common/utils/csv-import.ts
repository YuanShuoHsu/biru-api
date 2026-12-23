import { randomUUID } from 'crypto';

import { plainToInstance, type ClassConstructor } from 'class-transformer';
import {
  getMetadataStorage,
  isEmpty,
  validate,
  type ValidationError,
} from 'class-validator';

import { auditLog, type AuditedResource } from '../../db/schema/audit.js';
import {
  DEFAULT_LANGUAGE,
  type Language,
  type LocalizedText,
} from '../../db/schema/enums.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import type { AuditSubTable } from '../decorators/audit.decorator.js';
import type {
  ImportRowErrorDto,
  ImportRowResultDto,
} from '../dto/csv-import.dto.js';

import { accessForbiddenError } from './access-forbidden-error.js';
import { diffAuditRows, type AuditRow } from './audit-diff.js';
import {
  AUDIT_IDENTITY_COLUMNS,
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
  args?: Record<string, unknown>,
): ImportRowErrorDto => ({
  column,
  code,
  message: importMessage(code, { column, ...args }),
});

// https://encoding.spec.whatwg.org/#interface-textdecoder
const decodeUtf8 = (buffer: Buffer) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw importBadRequestError('importFileNotUtf8');
  }
};

const allowedValues = (
  dto: ClassConstructor<object>,
  { constraints = {}, property }: ValidationError,
): string[] | undefined => {
  if (constraints.isBoolean) return ['true', 'false'];

  const failed = getMetadataStorage()
    .getTargetValidationMetadatas(dto, '', true, false)
    .find(
      ({ name, propertyName }) =>
        propertyName === property &&
        (name === 'isIn' || name === 'isEnum') &&
        name in constraints,
    );

  return (
    failed && Object.values(failed.constraints[0] as Record<string, string>)
  );
};

const valueError = (
  dto: ClassConstructor<object>,
  error: ValidationError,
): ImportRowErrorDto => {
  const { constraints = {}, property } = error;
  const value: unknown = error.value;
  if (constraints.whitelistValidation)
    return importRowError('importValueInvalid', property);

  const requiredLanguages = constraints.isCompleteLocalizedText
    ? CSV_LANGUAGES
    : constraints.isRequiredLocalizedText
      ? [DEFAULT_LANGUAGE]
      : [];
  const missingColumns = requiredLanguages
    .filter((language) => !(value as LocalizedText | undefined)?.[language])
    .map((language) => `${property}.${language}`);
  if (missingColumns.length)
    return importRowError('importValueRequired', property, {
      columns: missingColumns.join(', '),
    });

  const values = allowedValues(dto, error);
  if (values)
    return importRowError('importValueNotAllowed', property, {
      values: values.join(', '),
    });

  return isEmpty(typeof value === 'string' ? value.trim() : value)
    ? importRowError('importValueRequired', property, { columns: property })
    : importRowError('importValueInvalid', property);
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
            errors: errors.map((error) => valueError(dto, error)),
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

export const CSV_LANGUAGES = [
  'zh-TW',
  'en',
  'ja',
  'ko',
  'zh-CN',
] as const satisfies Language[];

export const csvLocalizedColumns = (prefix: string) =>
  CSV_LANGUAGES.map((language) => `${prefix}${language}`);

export const csvLocalizedText = (
  record: CsvRecord,
  prefix: string,
): LocalizedText | undefined => {
  const entries = Object.entries(record).filter(([key]) =>
    key.startsWith(prefix),
  );

  return entries.length
    ? Object.fromEntries(
        entries
          .filter(([, value]) => value.trim())
          .map(([key, value]) => [key.slice(prefix.length), value.trim()]),
      )
    : undefined;
};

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
  const planned = rows.map((validated): PlannedImportRow<T, E> => {
    const row = {
      ...validated,
      name: validated.record?.[name.column]?.trim() || undefined,
    };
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
  target: { resource: AuditedResource; id: string; via?: AuditSubTable },
  organizationId: string | null,
  actor: ImportActor,
  before: AuditRow | undefined,
  after: AuditRow | undefined,
) => {
  const { resource, id, via } = target;
  const scope = via ?? resource;
  const changes = diffAuditRows(
    before,
    after,
    AUDIT_IGNORED_COLUMNS[scope],
    AUDIT_IDENTITY_COLUMNS[scope],
  );
  if (!Object.keys(changes).length) return;

  const [labels, [changeLabels]] = await Promise.all([
    resolveAuditLabels(tx, resource, new Map([[id, via ? undefined : after]])),
    resolveChangeLabels(tx, [{ scope, changes }]),
  ]);

  await tx.insert(auditLog).values({
    id: randomUUID(),
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    organizationId,
    resource,
    resourceId: id,
    ...labels.get(id),
    action: via || before ? 'update' : 'create',
    changes,
    changeLabels,
  });
};
