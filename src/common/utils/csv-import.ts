import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validate } from 'class-validator';

import type {
  ImportRowErrorDto,
  ImportRowResultDto,
} from '../dto/csv-import.dto.js';

import { parseCsv } from './csv.js';
import {
  importBadRequestError,
  importMessage,
  type ImportErrorCode,
} from './import-errors.js';

export type CsvRecord = Record<string, string>;

export type ValidatedCsvRow<T> = {
  row: number;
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

// 選項比照全域的 I18nValidationPipe（src/main.ts），驗證規則才會與逐筆新增相同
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

      const data = plainToInstance(
        dto,
        toPlain(Object.fromEntries(header.map((key, i) => [key, cells[i]]))),
      );
      const errors = await validate(data, {
        forbidNonWhitelisted: true,
        whitelist: true,
      });

      return errors.length
        ? {
            row,
            data: null,
            errors: errors.map(({ property }) =>
              importRowError('importValueInvalid', property),
            ),
          }
        : { row, data, errors: [] };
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
