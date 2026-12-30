import { DrizzleQueryError } from 'drizzle-orm';

import {
  isDatabaseBusy,
  isUnstorableDateTime,
  isUnstorableText,
  isUniqueViolation,
  pgErrorCode,
} from './pg-errors.js';

describe('pgErrorCode', () => {
  it('取 drizzle 包起來的 pg 錯誤碼', () => {
    expect(pgErrorCode({ cause: { code: '23503' } })).toBe('23503');
    expect(pgErrorCode(new Error('boom'))).toBeUndefined();
  });
});

describe('isUniqueViolation', () => {
  it('只有唯一鍵衝突 23505 算數', () => {
    expect(isUniqueViolation({ cause: { code: '23505' } })).toBe(true);
    expect(isUniqueViolation({ cause: { code: '23503' } })).toBe(false);
  });
});

describe('isUnstorableText', () => {
  it('文字含 NUL 的 22021 與 jsonb 的 22P05 算數', () => {
    expect(isUnstorableText({ cause: { code: '22021' } })).toBe(true);
    expect(isUnstorableText({ cause: { code: '22P05' } })).toBe(true);
    expect(isUnstorableText({ cause: { code: '23505' } })).toBe(false);
    expect(isUnstorableText(new Error('boom'))).toBe(false);
    expect(isUnstorableText(null)).toBe(false);
    expect(isUnstorableText(undefined)).toBe(false);
  });
});

describe('isUnstorableDateTime', () => {
  it('只有超過西元 9999 年的時間被讀成時區位移的 22009 算數', () => {
    expect(isUnstorableDateTime({ cause: { code: '22009' } })).toBe(true);
    expect(isUnstorableDateTime({ cause: { code: '22007' } })).toBe(false);
    expect(isUnstorableDateTime({ cause: { code: '22008' } })).toBe(false);
    expect(isUnstorableDateTime({ cause: { code: '22021' } })).toBe(false);
    expect(isUnstorableDateTime(new Error('boom'))).toBe(false);
    expect(isUnstorableDateTime(null)).toBe(false);
  });
});

describe('isDatabaseBusy', () => {
  it.each([
    new Error('timeout exceeded when trying to connect'),
    new Error('Connection terminated due to connection timeout'),
    new Error(
      '(ECHECKOUTTIMEOUT) unable to check out connection from the pool after 60000ms in Transaction mode',
    ),
    new Error('(EMAXCONN) max client connections reached, limit: 200'),
    Object.assign(new Error('lock timeout'), { code: '55P03' }),
    Object.assign(new Error('too many connections'), { code: '53300' }),
  ])('%s 算忙碌，被 drizzle 或 better-auth 包起來也算', (error) => {
    expect(isDatabaseBusy(error)).toBe(true);
    expect(isDatabaseBusy(new DrizzleQueryError('select 1', [], error))).toBe(
      true,
    );
    expect(
      isDatabaseBusy(
        new Error('Failed to get session', {
          cause: new DrizzleQueryError('select 1', [], error),
        }),
      ),
    ).toBe(true);
  });

  it.each([
    new Error('boom'),
    Object.assign(new Error('duplicate key'), { code: '23505' }),
    new Error('Connection terminated unexpectedly'),
    null,
    undefined,
  ])('%s 不算忙碌', (error) => {
    expect(isDatabaseBusy(error)).toBe(false);
  });
});
