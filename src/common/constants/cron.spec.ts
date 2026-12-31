import { afterEach, describe, expect, it, vi } from 'vitest';

const cronEnabled = async (env: Record<string, string>) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import('./cron.js')).CRON_ENABLED;
};

describe('CRON_ENABLED', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('follows ECPAY_OPERATION_MODE when CRON_ENABLED is unset', async () => {
    expect(
      await cronEnabled({
        CRON_ENABLED: '',
        ECPAY_OPERATION_MODE: 'Production',
      }),
    ).toBe(true);
    expect(
      await cronEnabled({ CRON_ENABLED: '', ECPAY_OPERATION_MODE: 'Test' }),
    ).toBe(false);
  });

  it('takes CRON_ENABLED over ECPAY_OPERATION_MODE when it is set', async () => {
    expect(
      await cronEnabled({ CRON_ENABLED: 'true', ECPAY_OPERATION_MODE: 'Test' }),
    ).toBe(true);
    expect(
      await cronEnabled({
        CRON_ENABLED: 'false',
        ECPAY_OPERATION_MODE: 'Production',
      }),
    ).toBe(false);
  });
});

describe('TICKET_CRON_ENABLED', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['', 'Test', '', false],
    ['', 'Test', 'k'.repeat(16), true],
    ['', 'Production', '', true],
    ['false', 'Test', 'k'.repeat(16), false],
  ])(
    'CRON_ENABLED=%s, %s, ticket key "%s" → %s',
    async (cron, mode, key, expected) => {
      vi.stubEnv('CRON_ENABLED', cron);
      vi.stubEnv('ECPAY_OPERATION_MODE', mode);
      vi.stubEnv('ECPAY_TICKET_HASH_KEY', key);
      vi.resetModules();

      expect((await import('./cron.js')).TICKET_CRON_ENABLED).toBe(expected);
    },
  );
});

describe('INVOICE_RECONCILIATION_CRON_ENABLED', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['true', 'Test', false],
    ['', 'Production', true],
    ['false', 'Production', false],
  ])('CRON_ENABLED=%s, %s → %s', async (cron, mode, expected) => {
    vi.stubEnv('CRON_ENABLED', cron);
    vi.stubEnv('ECPAY_OPERATION_MODE', mode);
    vi.resetModules();

    expect(
      (await import('./cron.js')).INVOICE_RECONCILIATION_CRON_ENABLED,
    ).toBe(expected);
  });
});
