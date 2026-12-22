import {
  Column,
  SQL,
  and,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  is,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  not,
  notIlike,
  or,
  sql,
} from 'drizzle-orm';
import { PgTimestamp, PgTimestampString } from 'drizzle-orm/pg-core';
import { isISO8601 } from 'class-validator';
import { getCountries, getCountryCallingCode } from 'libphonenumber-js';

import { PLATFORM_TIMEZONE } from '../constants/timezone.js';

export const NO_VALUE_OPERATORS: readonly string[] = ['isEmpty', 'isNotEmpty'];

// https://www.postgresql.org/docs/current/functions-matching.html#FUNCTIONS-LIKE
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

// SQL 輸入必須是存 UTC 牆上時間的 timestamp without time zone；timestamptz 的運算式要先 AT TIME ZONE 'UTC'
const storesInstant = (column: Column | SQL) =>
  (is(column, PgTimestamp) || is(column, PgTimestampString)) &&
  column.withTimezone;

// https://www.postgresql.org/docs/current/functions-datetime.html#FUNCTIONS-DATETIME-ZONECONVERT
const platformTime = (column: Column | SQL) =>
  storesInstant(column)
    ? sql`${column} AT TIME ZONE ${PLATFORM_TIMEZONE}`
    : sql`${column} AT TIME ZONE 'UTC' AT TIME ZONE ${PLATFORM_TIMEZONE}`;

const platformDayStart = (column: Column | SQL, date: SQL) => {
  const instant = sql`(${date}::timestamp AT TIME ZONE ${PLATFORM_TIMEZONE})`;

  return storesInstant(column) ? instant : sql`(${instant} AT TIME ZONE 'UTC')`;
};

export const localTimeText = (column: Column | SQL): SQL =>
  sql`TO_CHAR(${platformTime(column)}, 'YYYY/MM/DD HH24:MI:SS')`;

export const buildStringFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const colSql = sql`${column}`;

  switch (operator) {
    case 'contains':
      return ilike(colSql, `%${escapeLike(value)}%`);
    case 'doesNotContain':
      return or(isNull(colSql), notIlike(colSql, `%${escapeLike(value)}%`));
    case 'equals':
      return eq(colSql, value);
    case 'doesNotEqual':
      return or(isNull(colSql), ne(colSql, value));
    case 'startsWith':
      return ilike(colSql, `${escapeLike(value)}%`);
    case 'endsWith':
      return ilike(colSql, `%${escapeLike(value)}`);
    case 'isEmpty':
      return or(isNull(colSql), eq(colSql, ''));
    case 'isNotEmpty':
      return and(isNotNull(colSql), ne(colSql, ''));
    case 'isAnyOf': {
      const values = value.split(',').filter(Boolean);
      if (values.length === 0) return undefined;

      return values.length === 1
        ? eq(colSql, values[0])
        : inArray(colSql, values);
    }
  }
};

const NEGATED_PHONE_OPERATORS: Record<string, string> = {
  doesNotContain: 'contains',
  doesNotEqual: 'equals',
};

const CALLING_CODES = [
  ...new Set(getCountries().map((country) => getCountryCallingCode(country))),
].join('|');

const PHONE_INPUT_MAX_LENGTH = 30;

// 電話存成 E.164（+886912345678），使用者輸入的多半是國內寫法（0912-345-678），原樣比對不到
// https://www.itu.int/rec/T-REC-E.164
const phoneMatches = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  if (
    value.length > PHONE_INPUT_MAX_LENGTH ||
    !/^\+?[\d\s()-]*\d[\d\s()-]*$/.test(value.trim())
  )
    return undefined;

  const digits = value.replace(/\D/g, '');
  const prefix = value.includes('+')
    ? `^\\+${digits}`
    : /^0[1-9]/.test(digits)
      ? `^\\+(${CALLING_CODES})${digits.slice(1)}`
      : undefined;

  switch (operator) {
    case 'contains':
      return sql`${column} ~ ${prefix ? `${prefix}|${digits}` : digits}`;
    case 'equals':
      return prefix === undefined
        ? undefined
        : sql`${column} ~ ${`${prefix}$`}`;
    case 'startsWith':
      return sql`${column} ~ ${prefix ?? `^\\+${digits}`}`;
    case 'endsWith':
      return sql`${column} ~ ${prefix ? `${prefix}$|${digits}$` : `${digits}$`}`;
  }
};

export const buildPhoneFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  if (operator === 'isAnyOf')
    return or(
      ...value
        .split(',')
        .filter(Boolean)
        .map((entry) => buildPhoneFilterCondition(column, 'equals', entry)),
    );

  const positive = NEGATED_PHONE_OPERATORS[operator];
  if (positive) {
    const matches = buildPhoneFilterCondition(column, positive, value);
    return matches && or(isNull(sql`${column}`), not(matches));
  }

  return or(
    buildStringFilterCondition(column, operator, value),
    phoneMatches(column, operator, value),
  );
};

const NEGATED_STRING_OPERATORS: Record<string, string> = {
  doesNotContain: 'contains',
  doesNotEqual: 'equals',
  isEmpty: 'isNotEmpty',
};

export const buildLocalizedTextFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string | undefined,
): SQL | undefined => {
  if (!value && !NO_VALUE_OPERATORS.includes(operator)) return undefined;

  const matchOperator = NEGATED_STRING_OPERATORS[operator] ?? operator;
  const valueMatches = buildStringFilterCondition(
    sql`entry.value`,
    matchOperator,
    value || '',
  );
  if (!valueMatches) return undefined;

  const anyValueMatches = sql`exists (select 1 from jsonb_each_text(${column}) as entry where ${valueMatches})`;

  return matchOperator === operator ? anyValueMatches : not(anyValueMatches);
};

export const isCalendarDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && isISO8601(value, { strict: true });

export const buildDateFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const colSql = sql`${column}`;

  if (operator === 'isEmpty') return isNull(colSql);
  if (operator === 'isNotEmpty') return isNotNull(colSql);
  if (!isCalendarDate(value)) return undefined;

  const start = platformDayStart(column, sql`${value}::date`);
  const nextStart = platformDayStart(column, sql`(${value}::date + 1)`);

  switch (operator) {
    case 'is':
      return and(gte(colSql, start), lt(colSql, nextStart));
    case 'not':
      return or(lt(colSql, start), gte(colSql, nextStart));
    case 'after':
      return gte(colSql, nextStart);
    case 'onOrAfter':
      return gte(colSql, start);
    case 'before':
      return lt(colSql, start);
    case 'onOrBefore':
      return lt(colSql, nextStart);
  }
};

const asNumeric = (value: number) => sql`${value}::numeric`;

export const buildNumberFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const colSql = sql`${column}`;

  if (operator === 'isEmpty') return isNull(colSql);
  if (operator === 'isNotEmpty') return isNotNull(colSql);

  if (operator === 'isAnyOf') {
    const values = value
      .split(',')
      .filter(Boolean)
      .map(Number)
      .filter(Number.isFinite)
      .map(asNumeric);
    if (values.length === 0) return undefined;

    return values.length === 1
      ? eq(colSql, values[0])
      : inArray(colSql, values);
  }

  const num = Number(value);
  if (!value || !Number.isFinite(num)) return undefined;

  const target = asNumeric(num);

  switch (operator) {
    case '=':
      return eq(colSql, target);
    case '!=':
      return ne(colSql, target);
    case '>':
      return gt(colSql, target);
    case '>=':
      return gte(colSql, target);
    case '<':
      return lt(colSql, target);
    case '<=':
      return lte(colSql, target);
  }
};

const buildEnumFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const colSql = sql`(${column})::text`;

  if (!value) return undefined;

  switch (operator) {
    case 'is':
      return eq(colSql, value);
    case 'not':
      return or(isNull(colSql), ne(colSql, value));
    case 'isAnyOf': {
      const values = value.split(',').filter(Boolean);
      if (values.length === 0) return undefined;

      return values.length === 1
        ? eq(colSql, values[0])
        : inArray(colSql, values);
    }
  }
};

const buildBooleanFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const colSql = sql`${column}`;

  if (operator === 'isEmpty') return isNull(colSql);
  if (operator === 'isNotEmpty') return isNotNull(colSql);

  if (value !== 'true' && value !== 'false') return undefined;

  const parsed = value === 'true';

  return operator === 'not' ? ne(colSql, parsed) : eq(colSql, parsed);
};

export const buildPlainDateFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const colSql = sql`${column}`;

  if (operator === 'isEmpty') return isNull(colSql);
  if (operator === 'isNotEmpty') return isNotNull(colSql);
  if (!isCalendarDate(value)) return undefined;

  const targetDate = sql`${value}::date`;

  switch (operator) {
    case 'is':
      return sql`${colSql} = ${targetDate}`;
    case 'not':
      return sql`${colSql} != ${targetDate}`;
    case 'after':
      return sql`${colSql} > ${targetDate}`;
    case 'onOrAfter':
      return sql`${colSql} >= ${targetDate}`;
    case 'before':
      return sql`${colSql} < ${targetDate}`;
    case 'onOrBefore':
      return sql`${colSql} <= ${targetDate}`;
  }
};

const buildMonthFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return undefined;

  const colSql = sql`${column}`;

  switch (operator) {
    case 'is':
      return eq(colSql, value);
    case 'not':
      return ne(colSql, value);
    case 'after':
      return gt(colSql, value);
    case 'onOrAfter':
      return gte(colSql, value);
    case 'before':
      return lt(colSql, value);
    case 'onOrBefore':
      return lte(colSql, value);
  }
};

export const buildArrayOverlapCondition = (
  column: Column | SQL,
  value: string,
): SQL | undefined => {
  const values = value.split(',').filter(Boolean);
  if (!values.length) return undefined;

  return sql`${column}::text[] && ARRAY[${sql.join(
    values.map((entry) => sql`${entry}`),
    sql`, `,
  )}]::text[]`;
};

const buildArrayEnumFilterCondition = (
  column: Column | SQL,
  operator: string,
  value: string,
): SQL | undefined => {
  const overlap = buildArrayOverlapCondition(column, value);
  if (!overlap) return undefined;

  return operator === 'not' ? sql`NOT (${overlap})` : overlap;
};

export const parseQuickFilterEnums = (
  entries: string[] | undefined,
): { field: string; value: string }[] =>
  (entries ?? []).flatMap((entry) => {
    const separatorIndex = entry.indexOf(':');
    if (separatorIndex < 1) return [];

    const field = entry.slice(0, separatorIndex);
    const value = entry
      .slice(separatorIndex + 1)
      .split(',')
      .filter(Boolean)
      .join(',');

    return value ? [{ field, value }] : [];
  });

export const buildFilterCondition = (
  filterField: string,
  filterOperator: string,
  filterValue: string | undefined,
  fieldMap: Record<string, Column | SQL>,
  stringFields: readonly string[],
  dateFields: readonly string[],
  enumFields: readonly string[] = [],
  numberFields: readonly string[] = [],
  plainDateFields: readonly string[] = [],
  arrayEnumFields: readonly string[] = [],
  booleanFields: readonly string[] = [],
  monthFields: readonly string[] = [],
  phoneFields: readonly string[] = [],
): SQL | undefined => {
  const column = fieldMap[filterField];
  if (!column) return undefined;

  if (stringFields.includes(filterField)) {
    if (!filterValue && !NO_VALUE_OPERATORS.includes(filterOperator))
      return undefined;

    const buildTextCondition = phoneFields.includes(filterField)
      ? buildPhoneFilterCondition
      : buildStringFilterCondition;

    return buildTextCondition(column, filterOperator, filterValue || '');
  }

  if (dateFields.includes(filterField)) {
    return buildDateFilterCondition(column, filterOperator, filterValue || '');
  }

  if (enumFields.includes(filterField)) {
    return buildEnumFilterCondition(column, filterOperator, filterValue || '');
  }

  if (numberFields.includes(filterField)) {
    return buildNumberFilterCondition(
      column,
      filterOperator,
      filterValue || '',
    );
  }

  if (plainDateFields.includes(filterField)) {
    return buildPlainDateFilterCondition(
      column,
      filterOperator,
      filterValue || '',
    );
  }

  if (arrayEnumFields.includes(filterField)) {
    return buildArrayEnumFilterCondition(
      column,
      filterOperator,
      filterValue || '',
    );
  }

  if (booleanFields.includes(filterField)) {
    return buildBooleanFilterCondition(
      column,
      filterOperator,
      filterValue || '',
    );
  }

  if (monthFields.includes(filterField)) {
    return buildMonthFilterCondition(column, filterOperator, filterValue || '');
  }
};

export const buildQuickFilterCondition = ({
  customConditions = {},
  enumFields = [],
  fieldMap,
  quickFilterEnums,
  quickFilterValue,
  textConditions,
}: {
  customConditions?: Record<string, (value: string) => SQL | undefined>;
  enumFields?: readonly string[];
  fieldMap: Record<string, Column | SQL>;
  quickFilterEnums: string[] | undefined;
  quickFilterValue: string | undefined;
  textConditions: (value: string) => (SQL | undefined)[];
}): SQL | undefined => {
  const conditions: SQL[] = [];

  if (quickFilterValue) {
    const condition = or(...textConditions(quickFilterValue));
    if (condition) conditions.push(condition);
  }

  for (const { field, value } of parseQuickFilterEnums(quickFilterEnums)) {
    const condition = customConditions[field]
      ? customConditions[field](value)
      : buildFilterCondition(
          field,
          'isAnyOf',
          value,
          fieldMap,
          [],
          [],
          enumFields,
        );
    if (condition) conditions.push(condition);
  }

  return conditions.length ? or(...conditions) : undefined;
};
