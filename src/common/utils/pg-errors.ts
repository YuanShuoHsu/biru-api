export const pgErrorCode = (error: unknown) =>
  (error as { cause?: { code?: string } } | null | undefined)?.cause?.code;

export const isUniqueViolation = (error: unknown) =>
  pgErrorCode(error) === '23505';

export const isForeignKeyViolation = (error: unknown) =>
  pgErrorCode(error) === '23503';

export const isCheckViolation = (error: unknown) =>
  pgErrorCode(error) === '23514';

// https://www.postgresql.org/docs/current/errcodes-appendix.html
export const isUnstorableText = (error: unknown) =>
  ['22021', '22P05'].includes(pgErrorCode(error) ?? '');

export const isUnstorableDateTime = (error: unknown) =>
  pgErrorCode(error) === '22009';

const DATABASE_BUSY_CODES = ['53300', '55P03'];

// pg-pool 等不到連線的錯誤沒有錯誤碼；Supavisor 的一律是 XX000，要看訊息裡的代碼
// https://github.com/brianc/node-postgres/blob/master/packages/pg-pool/index.js
// https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits
const DATABASE_BUSY_MESSAGE =
  /^timeout exceeded when trying to connect$|^Connection terminated due to connection timeout$|\((?:ECHECKOUTTIMEOUT|EMAXCONN|EMAXCONNSESSION)\)/;

export const isDatabaseBusy = (error: unknown): boolean =>
  error instanceof Error &&
  (DATABASE_BUSY_CODES.includes((error as { code?: string }).code ?? '') ||
    DATABASE_BUSY_MESSAGE.test(error.message) ||
    isDatabaseBusy(error.cause));

export const pgConstraint = (error: unknown) =>
  (error as { cause?: { constraint?: string } }).cause?.constraint;
