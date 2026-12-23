import { APIError } from 'better-auth/api';

const OPTIONAL_TEXT_FIELDS = ['lastName', 'phoneNumber'] as const;
const NAME_FIELDS = ['name', 'firstName', 'lastName'] as const;
const NAME_MAX_LENGTH = 100;
const BIO_MAX_LENGTH = 160;

const blankToNull = (value: string | null | undefined) =>
  value?.trim() ? value.trim() : null;

export const assertNameLength = (name: unknown) => {
  if (typeof name === 'string' && name.length > NAME_MAX_LENGTH)
    throw new APIError('BAD_REQUEST', {
      code: 'NAME_TOO_LONG',
      message: `Names can't be longer than ${NAME_MAX_LENGTH} characters`,
    });
};

// 登入供應商給的名稱過長時不能丟錯，否則使用者無法登入
export const truncateNames = <T extends Record<string, unknown>>(
  user: T,
): T => ({
  ...user,
  ...Object.fromEntries(
    NAME_FIELDS.flatMap((field) => {
      const value = user[field];
      return typeof value === 'string'
        ? [[field, value.slice(0, NAME_MAX_LENGTH)]]
        : [];
    }),
  ),
});

export const normalizeUserFields = <T extends Record<string, unknown>>(
  user: T,
  action: 'create' | 'update',
): T => {
  const data: Record<string, unknown> = { ...user };

  if (action === 'create' || data.firstName !== undefined) {
    const { firstName } = data;
    if (typeof firstName !== 'string' || !firstName.trim())
      throw new APIError('BAD_REQUEST', {
        code: 'FIRST_NAME_REQUIRED',
        message: 'firstName is required',
      });

    data.firstName = firstName.trim();
  }

  for (const field of OPTIONAL_TEXT_FIELDS) {
    const value = data[field];
    if (value === undefined) continue;

    if (value != null && typeof value !== 'string')
      throw new APIError('BAD_REQUEST', {
        code: 'VALIDATION_ERROR',
        message: `${field} must be a string`,
      });

    data[field] = blankToNull(value);
  }

  for (const field of NAME_FIELDS) assertNameLength(data[field]);

  if (typeof data.bio === 'string' && data.bio.length > BIO_MAX_LENGTH)
    throw new APIError('BAD_REQUEST', {
      code: 'BIO_TOO_LONG',
      message: `bio can't be longer than ${BIO_MAX_LENGTH} characters`,
    });

  return data as T;
};
