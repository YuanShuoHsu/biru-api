import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { envSchema } from './env.validation.js';

const REQUIRED = {
  DATABASE_URL: 'postgres://user:secret@localhost:5432/biru',
  BETTER_AUTH_SECRET: 'better-auth-secret-value',
  BETTER_AUTH_URL: 'http://localhost:3001',
  NEXT_URL: 'http://localhost:3000',
  NEXT_ADMIN_URL: 'http://localhost:3002',
  FALLBACK_LANGUAGE: 'zh-TW',
  GOOGLE_CLIENT_ID: 'google-client-id',
  GOOGLE_CLIENT_SECRET: 'google-client-secret',
  FIELD_ENCRYPTION_KEYS: `v2:${Buffer.alloc(32, 2).toString('base64')}`,
  ECPAY_OPERATION_MODE: 'Test',
  ECPAY_BASE_MERCHANT_ID: '3002607',
  ECPAY_BASE_HASH_KEY: 'base-hash-key',
  ECPAY_BASE_HASH_IV: 'base-hash-iv',
  ECPAY_BASE_RETURN_URL: 'https://api.example.com/api/ecpay/return',
  ECPAY_INVOICE_MERCHANT_ID: '2000132',
  ECPAY_INVOICE_HASH_KEY: 'invoice-hash-key',
  ECPAY_INVOICE_HASH_IV: 'invoice-hash-iv',
  MAIL_HOST: 'smtp.example.com',
  MAIL_USER: 'mailer@example.com',
  MAIL_PASS: 'mail-password',
  S3_ENDPOINT: 'https://ref.supabase.co/storage/v1/s3',
  S3_REGION: 'ap-northeast-1',
  S3_ACCESS_KEY_ID: 's3-access-key',
  S3_SECRET_ACCESS_KEY: 's3-secret-key',
  S3_BUCKET: 'images',
  S3_PUBLIC_URL: 'https://ref.supabase.co/storage/v1/object/public/images',
};

const VAPID = {
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: Buffer.alloc(65, 4).toString('base64url'),
  VAPID_PRIVATE_KEY: Buffer.alloc(32, 7).toString('base64url'),
};

const TICKET = {
  ECPAY_TICKET_HASH_KEY: 'k'.repeat(16),
  ECPAY_TICKET_HASH_IV: 'v'.repeat(16),
};

const TICKET_MERCHANT = {
  ECPAY_TICKET_MERCHANT_ID: '3085676',
  ECPAY_TICKET_PAYMENT_HASH_KEY: 'p'.repeat(16),
  ECPAY_TICKET_PAYMENT_HASH_IV: 'i'.repeat(16),
};

const UBER_EATS = {
  UBER_EATS_CLIENT_ID: 'client',
  UBER_EATS_CLIENT_SECRET: 'secret',
  UBER_EATS_OPERATION_MODE: 'Production',
};

const FOODPANDA = {
  FOODPANDA_API_URL: 'https://foodpanda.invalid',
  FOODPANDA_USERNAME: 'username',
  FOODPANDA_PASSWORD: 'password',
  FOODPANDA_WEBHOOK_SECRET: 'secret',
};

const FULL = {
  ...REQUIRED,
  ...VAPID,
  ...TICKET,
  ...TICKET_MERCHANT,
  ...UBER_EATS,
  ...FOODPANDA,
  ECPAY_CREDIT_CHECK_CODE: '59997889',
  CRON_ENABLED: 'true',
  COOKIE_PREFIX: 'biru-stage',
  TRUSTED_PROXIES: '10.0.0.0/8',
  CLIENT_IP_HEADER: 'CF-Connecting-IP',
  CLIENT_IP_FORWARD_SECRET: 'x'.repeat(32),
  EMAIL_CAMPAIGN_DAILY_LIMIT: '50',
  PORT: '3001',
  NODE_ENV: 'production',
  CLAUDE_BIN: '/usr/local/bin/claude',
};

const failing = (env: Record<string, string | undefined>) => {
  const result = envSchema.safeParse(env);
  return result.success
    ? []
    : [...new Set(result.error.issues.map(({ path }) => path.join('.')))];
};

describe('envSchema', () => {
  it('passes a full config and returns every value unchanged', () => {
    expect(envSchema.parse(FULL)).toEqual(FULL);
  });

  it('passes with only the required variables', () => {
    expect(failing(REQUIRED)).toEqual([]);
  });

  it.each(Object.keys(REQUIRED))('fails when %s is missing', (name) => {
    expect(failing({ ...REQUIRED, [name]: undefined })).toEqual([name]);
  });

  it('fails when a required variable is empty', () => {
    expect(failing({ ...REQUIRED, BETTER_AUTH_SECRET: '' })).toEqual([
      'BETTER_AUTH_SECRET',
    ]);
  });

  it('does not need the mail variables when MAIL_PREVIEW is true', () => {
    const env = {
      ...REQUIRED,
      MAIL_PREVIEW: 'true',
      MAIL_HOST: undefined,
      MAIL_USER: undefined,
      MAIL_PASS: undefined,
    };
    expect(failing(env)).toEqual([]);
    expect(failing({ ...env, MAIL_PREVIEW: '1' })).toEqual([
      'MAIL_HOST',
      'MAIL_USER',
      'MAIL_PASS',
    ]);
  });

  it.each(['S3_ENDPOINT', 'S3_PUBLIC_URL'])(
    'accepts an http %s except in production',
    (name) => {
      const env = { ...REQUIRED, [name]: 'http://127.0.0.1:54321/storage' };

      expect(failing(env)).toEqual([]);
      expect(failing({ ...env, NODE_ENV: 'production' })).toEqual([name]);
      expect(
        failing({ ...REQUIRED, [name]: undefined, NODE_ENV: 'production' }),
      ).toEqual([name]);
    },
  );

  it('fails each missing VAPID variable when only some are set, and treats empty ones as unset', () => {
    expect(
      failing({ ...REQUIRED, ...VAPID, VAPID_PRIVATE_KEY: undefined }),
    ).toEqual(['VAPID_PRIVATE_KEY']);
    expect(
      failing({
        ...REQUIRED,
        NEXT_PUBLIC_VAPID_PUBLIC_KEY: '',
        VAPID_PRIVATE_KEY: '',
      }),
    ).toEqual([]);
  });

  it('fails the missing LINE variable when only one is set, and treats empty ones as unset', () => {
    expect(failing({ ...REQUIRED, LINE_CLIENT_ID: '1234567890' })).toEqual([
      'LINE_CLIENT_SECRET',
    ]);
    expect(
      failing({ ...REQUIRED, LINE_CLIENT_ID: '', LINE_CLIENT_SECRET: '' }),
    ).toEqual([]);
  });

  it('fails the missing ECPay ticket key when only one is set, and treats empty ones as unset', () => {
    expect(
      failing({ ...REQUIRED, ...TICKET, ECPAY_TICKET_HASH_IV: undefined }),
    ).toEqual(['ECPAY_TICKET_HASH_IV']);
    expect(
      failing({
        ...REQUIRED,
        ECPAY_TICKET_HASH_KEY: '',
        ECPAY_TICKET_HASH_IV: '',
      }),
    ).toEqual([]);
  });

  it('needs the whole ECPay ticket merchant and its ticket keys once any of it is set', () => {
    expect(
      failing({
        ...REQUIRED,
        ...TICKET,
        ...TICKET_MERCHANT,
        ECPAY_TICKET_PAYMENT_HASH_IV: undefined,
      }),
    ).toEqual(['ECPAY_TICKET_PAYMENT_HASH_IV']);
    expect(failing({ ...REQUIRED, ...TICKET_MERCHANT })).toEqual([
      'ECPAY_TICKET_HASH_KEY',
      'ECPAY_TICKET_HASH_IV',
    ]);
    expect(failing({ ...REQUIRED, ...TICKET })).toEqual([]);
  });

  it.each([
    ['Uber Eats', UBER_EATS],
    ['foodpanda', FOODPANDA],
  ])(
    'needs every %s variable once any is set, and treats empty ones as unset',
    (_, variables) => {
      const [first, ...rest] = Object.keys(variables);

      expect(
        failing({ ...REQUIRED, ...variables, [first]: undefined }),
      ).toEqual([first]);
      expect(failing({ ...REQUIRED, ...variables })).toEqual([]);
      expect(
        failing({
          ...REQUIRED,
          ...Object.fromEntries([first, ...rest].map((name) => [name, ''])),
        }),
      ).toEqual([]);
    },
  );

  it('needs MAIL_USER to be an email address only when VAPID is set without MAIL_FROM', () => {
    expect(failing({ ...FULL, MAIL_USER: 'mailer' })).toEqual(['MAIL_USER']);
    expect(
      failing({
        ...REQUIRED,
        ...VAPID,
        MAIL_PREVIEW: 'true',
        MAIL_USER: undefined,
      }),
    ).toEqual(['MAIL_USER']);
    expect(failing({ ...REQUIRED, MAIL_USER: 'mailer' })).toEqual([]);
    expect(
      failing({
        ...FULL,
        MAIL_USER: 'resend',
        MAIL_FROM: 'mailer@example.com',
      }),
    ).toEqual([]);
  });

  it('needs MAIL_FROM to be an email address, and treats an empty one as unset', () => {
    expect(failing({ ...REQUIRED, MAIL_FROM: 'resend' })).toEqual([
      'MAIL_FROM',
    ]);
    expect(failing({ ...FULL, MAIL_FROM: '' })).toEqual([]);
    expect(failing({ ...FULL, MAIL_USER: 'resend', MAIL_FROM: '' })).toEqual([
      'MAIL_USER',
    ]);
  });

  it.each([
    ['NEXT_PUBLIC_VAPID_PUBLIC_KEY', Buffer.alloc(64).toString('base64url')],
    ['NEXT_PUBLIC_VAPID_PUBLIC_KEY', `${VAPID.NEXT_PUBLIC_VAPID_PUBLIC_KEY}=`],
    ['VAPID_PRIVATE_KEY', Buffer.alloc(32).toString('base64')],
    ['BETTER_AUTH_URL', 'localhost:3001'],
    ['NEXT_URL', 'not a url'],
    ['NEXT_ADMIN_URL', 'ftp://admin.example.com'],
    ['ECPAY_BASE_RETURN_URL', '/api/ecpay/return'],
    ['S3_ENDPOINT', 'ref.supabase.co'],
    ['S3_PUBLIC_URL', 'storage/v1/object/public/images'],
    ['FALLBACK_LANGUAGE', 'zh-HK'],
    ['ECPAY_OPERATION_MODE', 'production'],
    ['ECPAY_TICKET_HASH_KEY', 'too-short'],
    ['PORT', 'abc'],
    ['PORT', '65536'],
    ['PORT', '0'],
    ['PORT', '03001'],
    ['CLIENT_IP_FORWARD_SECRET', 'x'.repeat(31)],
    ['CRON_ENABLED', 'yes'],
    ['EMAIL_CAMPAIGN_DAILY_LIMIT', '-1'],
    ['COOKIE_PREFIX', 'biru.stage'],
    ['FIELD_ENCRYPTION_KEYS', 'legacy'],
    ['FIELD_ENCRYPTION_KEYS', `${REQUIRED.FIELD_ENCRYPTION_KEYS},legacy`],
    ['FIELD_ENCRYPTION_KEYS', 'v2:c2hvcnQ='],
  ])('fails when %s is %j', (name, value) => {
    expect(failing({ ...FULL, [name]: value })).toEqual([name]);
  });

  it('counts the forward secret in bytes after trimming and ignores a blank one', () => {
    expect(
      failing({ ...FULL, CLIENT_IP_FORWARD_SECRET: '密'.repeat(11) }),
    ).toEqual([]);
    expect(
      failing({ ...FULL, CLIENT_IP_FORWARD_SECRET: ` ${'x'.repeat(31)} ` }),
    ).toEqual(['CLIENT_IP_FORWARD_SECRET']);
    expect(failing({ ...FULL, CLIENT_IP_FORWARD_SECRET: '  ' })).toEqual([]);
  });

  it('treats an empty CRON_ENABLED or COOKIE_PREFIX as unset', () => {
    expect(failing({ ...FULL, CRON_ENABLED: '', COOKIE_PREFIX: '' })).toEqual(
      [],
    );
  });
});

describe('ConfigModule with envSchema', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const boot = (env: Record<string, string | undefined>) => {
    for (const name of Object.keys(envSchema.shape))
      vi.stubEnv(name, env[name]);
    return ConfigModule.forRoot({
      ignoreEnvFile: true,
      validationSchema: envSchema,
    });
  };

  it('refuses to start, naming every failing variable without its value', async () => {
    const error = await boot({
      ...REQUIRED,
      DATABASE_URL: undefined,
      ECPAY_INVOICE_HASH_KEY: undefined,
      NEXT_URL: 'secret-looking-next-url',
      S3_BUCKET: undefined,
      FIELD_ENCRYPTION_KEYS: 'v2:secret-field-key',
      PORT: 'secret-port',
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    for (const name of [
      'DATABASE_URL',
      'ECPAY_INVOICE_HASH_KEY',
      'NEXT_URL',
      'S3_BUCKET',
      'FIELD_ENCRYPTION_KEYS',
      'PORT',
    ])
      expect(message).toContain(`${name}: `);
    for (const value of [
      'secret-looking-next-url',
      'secret-port',
      'secret-field-key',
      REQUIRED.ECPAY_BASE_HASH_KEY,
      REQUIRED.S3_SECRET_ACCESS_KEY,
    ])
      expect(message).not.toContain(value);
  });

  it('requires the shared invoice merchant only in Test mode', () => {
    const shared = {
      ECPAY_INVOICE_MERCHANT_ID: '',
      ECPAY_INVOICE_HASH_KEY: undefined,
      ECPAY_INVOICE_HASH_IV: undefined,
    };

    expect(failing({ ...REQUIRED, ...shared })).toEqual(Object.keys(shared));
    expect(
      failing({
        ...REQUIRED,
        ...shared,
        ECPAY_CREDIT_CHECK_CODE: '59997889',
        ECPAY_OPERATION_MODE: 'Production',
      }),
    ).toEqual([]);
  });

  it('serves undeclared variables and declared ones as the strings given', async () => {
    vi.stubEnv('JWT_ACCESS_SECRET', 'leftover');
    const moduleRef = await Test.createTestingModule({
      imports: [await boot({ ...FULL, NEXT_URL: ' http://localhost:3000 ' })],
    }).compile();
    const config = moduleRef.get(ConfigService);

    expect(config.get('JWT_ACCESS_SECRET')).toBe('leftover');
    expect(config.get('PORT')).toBe('3001');
    expect(config.get('NEXT_URL')).toBe(' http://localhost:3000 ');
  });
});
