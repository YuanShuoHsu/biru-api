// https://docs.nestjs.com/techniques/configuration#schema-validation
import { z } from 'zod';

import { fieldEncryptionKeys } from './common/utils/field-encryption.js';
import { languagesEnum } from './db/schema/enums.js';

const S3_URL_VARIABLES = ['S3_ENDPOINT', 'S3_PUBLIC_URL'] as const;

const TEST_INVOICE_VARIABLES = [
  'ECPAY_INVOICE_MERCHANT_ID',
  'ECPAY_INVOICE_HASH_KEY',
  'ECPAY_INVOICE_HASH_IV',
] as const;

const MAIL_VARIABLES = ['MAIL_HOST', 'MAIL_USER', 'MAIL_PASS'] as const;

const VAPID_VARIABLES = [
  'NEXT_PUBLIC_VAPID_PUBLIC_KEY',
  'VAPID_PRIVATE_KEY',
] as const;

const LINE_VARIABLES = ['LINE_CLIENT_ID', 'LINE_CLIENT_SECRET'] as const;

const TICKET_VARIABLES = [
  'ECPAY_TICKET_HASH_KEY',
  'ECPAY_TICKET_HASH_IV',
] as const;

const TICKET_MERCHANT_VARIABLES = [
  'ECPAY_TICKET_MERCHANT_ID',
  'ECPAY_TICKET_PAYMENT_HASH_KEY',
  'ECPAY_TICKET_PAYMENT_HASH_IV',
] as const;

const UBER_EATS_VARIABLES = [
  'UBER_EATS_CLIENT_ID',
  'UBER_EATS_CLIENT_SECRET',
  'UBER_EATS_OPERATION_MODE',
] as const;

const FOODPANDA_VARIABLES = [
  'FOODPANDA_API_URL',
  'FOODPANDA_CHAIN_CODE',
  'FOODPANDA_USERNAME',
  'FOODPANDA_PASSWORD',
  'FOODPANDA_WEBHOOK_SECRET',
] as const;

const isEmail = (value: string | undefined) =>
  /^[^\s@]+@[^\s@]+$/.test(value ?? '');

const isHttpUrl = (value: string) =>
  z.url({ protocol: /^https?$/ }).safeParse(value).success;

const isFieldEncryptionKeys = (value: string) => {
  try {
    fieldEncryptionKeys(value);
    return true;
  } catch {
    return false;
  }
};

const requiredOr =
  (invalid: string) =>
  ({ input }: { input?: unknown }) =>
    input === undefined ? 'is required' : invalid;

const required = z
  .string({ error: 'is required' })
  .min(1, { error: 'is required', abort: true });

const requiredUrl = required.refine(isHttpUrl, 'must be an http(s) URL');

const optionalVapidKey = (bytes: number) =>
  z
    .string()
    .refine(
      (value) =>
        !value ||
        (/^[A-Za-z0-9_-]+$/.test(value) &&
          Buffer.from(value, 'base64url').length === bytes),
      `must be a ${bytes}-byte URL-safe base64 key`,
    )
    .optional();

const optionalUrl = z
  .string()
  .refine((value) => !value || isHttpUrl(value), 'must be an http(s) URL')
  .optional();

const optionalEcpayKey = z
  .string()
  .regex(/^[A-Za-z0-9]{16}$/, 'must be 16 letters or digits')
  .or(z.literal(''))
  .optional();

export const envSchema = z
  .object({
    DATABASE_URL: required,
    BETTER_AUTH_SECRET: required,
    BETTER_AUTH_URL: requiredUrl,
    NEXT_URL: requiredUrl,
    NEXT_ADMIN_URL: requiredUrl,
    FALLBACK_LANGUAGE: z.enum(languagesEnum.enumValues, {
      error: requiredOr(
        `must be one of ${languagesEnum.enumValues.join(', ')}`,
      ),
    }),
    GOOGLE_CLIENT_ID: required,
    GOOGLE_CLIENT_SECRET: required,
    GOOGLE_CLOUD_API_KEY: z.string().optional(),
    LINE_CLIENT_ID: z.string().optional(),
    LINE_CLIENT_SECRET: z.string().optional(),
    ECPAY_OPERATION_MODE: z.enum(['Test', 'Production'], {
      error: requiredOr('must be Test or Production'),
    }),
    CRON_ENABLED: z
      .string()
      .refine(
        (value) => !value || value === 'true' || value === 'false',
        'must be true or false',
      )
      .optional(),
    COOKIE_PREFIX: z
      .string()
      .regex(/^[A-Za-z0-9_-]*$/, 'must be letters, digits, - or _')
      .optional(),
    ECPAY_BASE_MERCHANT_ID: required,
    ECPAY_BASE_HASH_KEY: required,
    ECPAY_BASE_HASH_IV: required,
    ECPAY_BASE_RETURN_URL: requiredUrl,
    ECPAY_INVOICE_MERCHANT_ID: z.string().optional(),
    ECPAY_INVOICE_HASH_KEY: z.string().optional(),
    ECPAY_INVOICE_HASH_IV: z.string().optional(),
    ECPAY_CREDIT_CHECK_CODE: z.string().optional(),
    ECPAY_TICKET_HASH_KEY: optionalEcpayKey,
    ECPAY_TICKET_HASH_IV: optionalEcpayKey,
    ECPAY_TICKET_MERCHANT_ID: z.string().optional(),
    ECPAY_TICKET_PAYMENT_HASH_KEY: optionalEcpayKey,
    ECPAY_TICKET_PAYMENT_HASH_IV: optionalEcpayKey,
    ECPAY_TICKET_CREDIT_CHECK_CODE: z.string().optional(),
    UBER_EATS_CLIENT_ID: z.string().optional(),
    UBER_EATS_CLIENT_SECRET: z.string().optional(),
    UBER_EATS_OPERATION_MODE: z
      .enum(['Test', 'Production'], { error: 'must be Test or Production' })
      .or(z.literal(''))
      .optional(),
    FOODPANDA_API_URL: optionalUrl,
    FOODPANDA_CHAIN_CODE: z.string().optional(),
    FOODPANDA_USERNAME: z.string().optional(),
    FOODPANDA_PASSWORD: z.string().optional(),
    FOODPANDA_WEBHOOK_SECRET: z.string().optional(),
    MAIL_PREVIEW: z.string().optional(),
    MAIL_HOST: z.string().optional(),
    MAIL_USER: z.string().optional(),
    MAIL_PASS: z.string().optional(),
    MAIL_FROM: z
      .string()
      .refine((value) => !value || isEmail(value), 'must be an email address')
      .optional(),
    S3_ENDPOINT: requiredUrl,
    S3_REGION: required,
    S3_ACCESS_KEY_ID: required,
    S3_SECRET_ACCESS_KEY: required,
    S3_BUCKET: required,
    S3_PUBLIC_URL: requiredUrl,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: optionalVapidKey(65),
    VAPID_PRIVATE_KEY: optionalVapidKey(32),
    TRUSTED_PROXIES: z.string().optional(),
    CLIENT_IP_HEADER: z.string().optional(),
    CLIENT_IP_FORWARD_SECRET: z
      .string()
      .refine(
        (value) => !value.trim() || Buffer.byteLength(value.trim()) >= 32,
        'must be at least 32 bytes',
      )
      .optional(),
    FIELD_ENCRYPTION_KEYS: required.refine(
      isFieldEncryptionKeys,
      'must be comma-separated v<number>:<base64 32 bytes> keys with unique versions',
    ),
    SENTRY_DSN: optionalUrl,
    SENTRY_ENVIRONMENT: z.string().optional(),
    EMAIL_CAMPAIGN_DAILY_LIMIT: z
      .string()
      .regex(/^\d*$/, 'must be a non-negative integer')
      .optional(),
    PORT: z
      .string()
      .regex(/^[1-9]\d*$/, 'must be a port number')
      .refine((value) => Number(value) <= 65535, 'must be a port number')
      .optional(),
    NODE_ENV: z.string().optional(),
  })
  .superRefine(
    (env, ctx) => {
      if (env.MAIL_PREVIEW !== 'true')
        for (const name of MAIL_VARIABLES)
          if (!env[name])
            ctx.addIssue({
              code: 'custom',
              path: [name],
              message: 'is required unless MAIL_PREVIEW is true',
            });
      if (env.ECPAY_OPERATION_MODE === 'Test')
        for (const name of TEST_INVOICE_VARIABLES)
          if (!env[name])
            ctx.addIssue({
              code: 'custom',
              path: [name],
              message: 'is required when ECPAY_OPERATION_MODE is Test',
            });
      if (env.NODE_ENV === 'production')
        for (const name of S3_URL_VARIABLES)
          if (isHttpUrl(env[name]) && new URL(env[name]).protocol !== 'https:')
            ctx.addIssue({
              code: 'custom',
              path: [name],
              message: 'must be an https URL in production',
            });
      const unsetVapid = VAPID_VARIABLES.filter((name) => !env[name]);
      if (unsetVapid.length && unsetVapid.length < VAPID_VARIABLES.length)
        for (const name of unsetVapid)
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when any VAPID variable is set',
          });
      const unsetLine = LINE_VARIABLES.filter((name) => !env[name]);
      if (unsetLine.length && unsetLine.length < LINE_VARIABLES.length)
        for (const name of unsetLine)
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when any LINE variable is set',
          });
      for (const [platform, names] of [
        ['Uber Eats', UBER_EATS_VARIABLES],
        ['foodpanda', FOODPANDA_VARIABLES],
      ] as const) {
        const unset = names.filter((name) => !env[name]);
        if (unset.length < names.length)
          for (const name of unset)
            ctx.addIssue({
              code: 'custom',
              path: [name],
              message: `is required when any ${platform} variable is set`,
            });
      }
      const unsetTicket = TICKET_VARIABLES.filter((name) => !env[name]);
      if (unsetTicket.length && unsetTicket.length < TICKET_VARIABLES.length)
        for (const name of unsetTicket)
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: 'is required when any ECPay ticket variable is set',
          });
      const unsetTicketMerchant = TICKET_MERCHANT_VARIABLES.filter(
        (name) => !env[name],
      );
      if (unsetTicketMerchant.length < TICKET_MERCHANT_VARIABLES.length)
        for (const name of [
          ...unsetTicketMerchant,
          ...(unsetTicket.length === TICKET_VARIABLES.length
            ? unsetTicket
            : []),
        ])
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message:
              'is required when any ECPay ticket merchant variable is set',
          });
      // https://www.rfc-editor.org/rfc/rfc8292#section-2.1
      if (
        unsetVapid.length < VAPID_VARIABLES.length &&
        !env.MAIL_FROM &&
        !isEmail(env.MAIL_USER)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['MAIL_USER'],
          message:
            'must be an email address when any VAPID variable is set and MAIL_FROM is not',
        });
    },
    { when: () => true },
  );
