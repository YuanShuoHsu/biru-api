import type { ConfigService } from '@nestjs/config';

import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import { diffAuditRows } from '../../common/utils/audit-diff.js';
import { AUDIT_IGNORED_COLUMNS } from '../../common/utils/audit-resources.js';
import { decryptField } from '../../common/utils/field-encryption.js';
import { ecpayInvoiceMerchant } from '../../db/schema/ecpay-merchants.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayMerchantsService } from './ecpay-merchants.service.js';

const credentials = {
  merchantId: '3002607',
  hashKey: 'pwFHCqoQZGmho4w6',
  hashIv: 'EkRm7iFT261dpevs',
};

const BRAND_MERCHANT_ID = '3085340';
const TICKET_MERCHANT_ID = '3085676';

describe('EcpayMerchantsService（PGlite）', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: EcpayMerchantsService;

  const invoiceRow = async () =>
    db.query.organizationInvoiceSetting.findFirst({
      where: eq(schema.organizationInvoiceSetting.organizationId, 'org'),
    });

  const paymentRow = async () =>
    db.query.organizationPaymentMerchant.findFirst({
      where: eq(schema.organizationPaymentMerchant.organizationId, 'org'),
    });

  const credentialsRow = async (merchantId = '3002607') =>
    db.query.ecpayPaymentMerchant.findFirst({
      where: eq(schema.ecpayPaymentMerchant.merchantId, merchantId),
    });

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    vi.stubEnv(
      'FIELD_ENCRYPTION_KEYS',
      `v2:${Buffer.alloc(32, 2).toString('base64')}`,
    );
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    service = new EcpayMerchantsService(db, {
      get: () => TICKET_MERCHANT_ID,
      getOrThrow: () => BRAND_MERCHANT_ID,
    } as unknown as ConfigService);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, deleted_record, ecpay_invoice_merchant, ecpay_payment_merchant cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
    `);
  });

  it('只回是否已設定與特店編號，不回金鑰或密文', async () => {
    await client.exec(
      `insert into organization_operating_type (organization_id, operating_type) values ('org', 'direct')`,
    );
    await service.setMerchant('org', 'payment', credentials);
    await service.setMerchant('org', 'invoice', credentials);

    const merchants = await service.merchants('org');

    expect(merchants).toEqual({
      payment: {
        configured: true,
        creditCheckCodeConfigured: false,
        merchantId: '3002607',
      },
      invoice: { configured: true, merchantId: '3002607' },
      paymentResolution: { source: 'store' },
    });
    const serialized = JSON.stringify(merchants);
    expect(serialized).not.toContain(credentials.hashKey);
    expect(serialized).not.toContain(credentials.hashIv);
    expect(serialized).not.toContain(
      (await credentialsRow())!.encryptedHashKey,
    );
  });

  it.each([
    ['direct', { source: 'brand' }],
    ['franchise', { source: null, reason: 'franchiseMissingCredentials' }],
  ] as const)(
    '%s 門市沒有自己的金流特店時的付款來源',
    async (operatingType, expected) => {
      await client.exec(
        `insert into organization_operating_type (organization_id, operating_type) values ('org', '${operatingType}')`,
      );

      await expect(service.merchants('org')).resolves.toEqual({
        payment: {
          configured: false,
          creditCheckCodeConfigured: false,
          merchantId: null,
        },
        invoice: { configured: false, merchantId: null },
        paymentResolution: expected,
      });
    },
  );

  it('沒有經營型態的門市視為未分類，即使有自己的金流特店也不能線上付款', async () => {
    await service.setMerchant('org', 'payment', credentials);

    await expect(service.merchants('org')).resolves.toMatchObject({
      paymentResolution: { source: null, reason: 'unclassified' },
    });
  });

  it('金鑰加密存放，可以解回原值；再設定一次會覆寫', async () => {
    await service.setMerchant('org', 'payment', {
      merchantId: '2000132',
      hashKey: '5294y06JbISpM5x9',
      hashIv: 'v77hoKGq4kWxNNIS',
    });
    await service.setMerchant('org', 'payment', credentials);

    expect((await paymentRow())!.paymentMerchantId).toBe('3002607');
    const row = (await credentialsRow())!;
    expect(row.encryptedHashKey).not.toBe(credentials.hashKey);
    expect(decryptField(row.encryptedHashKey, 'ecpayMerchant')).toBe(
      credentials.hashKey,
    );
    expect(decryptField(row.encryptedHashIv, 'ecpayMerchant')).toBe(
      credentials.hashIv,
    );
  });

  it('商家檢查碼加密存放，只回是否已設定；沒帶就沿用', async () => {
    await expect(
      service.setMerchant('org', 'payment', {
        ...credentials,
        creditCheckCode: '59997889',
      }),
    ).resolves.toMatchObject({ payment: { creditCheckCodeConfigured: true } });
    const { encryptedCreditCheckCode } = (await credentialsRow())!;
    expect(encryptedCreditCheckCode).not.toContain('59997889');
    expect(decryptField(encryptedCreditCheckCode!, 'ecpayMerchant')).toBe(
      '59997889',
    );

    await expect(
      service.setMerchant('org', 'payment', credentials),
    ).resolves.toMatchObject({ payment: { creditCheckCodeConfigured: true } });
  });

  it.each([
    ['', BRAND_MERCHANT_ID],
    ['票券', TICKET_MERCHANT_ID],
  ])(
    '金流不能填品牌自己的%s特店編號，否則加盟門市的款項會進品牌帳戶',
    async (_, merchantId) => {
      await expect(
        service.setMerchant('org', 'payment', {
          ...credentials,
          merchantId,
        }),
      ).rejects.toMatchObject({
        response: { code: 'brandMerchantNotAllowed' },
      });
      expect(await paymentRow()).toBeUndefined();
    },
  );

  it('發票特店只更新特店欄位，保留先填的統編與稅籍日期', async () => {
    await client.exec(`
      insert into organization_invoice_setting (organization_id, tax_id, tax_suspended_from)
      values ('org', '12345678', '2026-07-01')
    `);

    await service.setMerchant('org', 'invoice', credentials);
    const configured = (await invoiceRow())!;
    expect(configured).toMatchObject({
      taxId: '12345678',
      taxSuspendedFrom: '2026-07-01',
      invoiceMerchantId: '3002607',
      invoiceCredentialsUpdatedAt: expect.any(Date),
    });
    const [keys] = await db.select().from(ecpayInvoiceMerchant);
    expect(decryptField(keys.encryptedHashKey, 'ecpayMerchant')).toBe(
      credentials.hashKey,
    );

    await expect(service.removeMerchant('org', 'invoice')).resolves.toEqual(
      expect.objectContaining({
        invoice: { configured: false, merchantId: null },
      }),
    );
    expect(await invoiceRow()).toMatchObject({
      taxId: '12345678',
      taxSuspendedFrom: '2026-07-01',
      invoiceMerchantId: null,
      invoiceCredentialsUpdatedAt: null,
    });
  });

  it('移除金流特店會刪掉那一列', async () => {
    await service.setMerchant('org', 'payment', credentials);

    await service.removeMerchant('org', 'payment');

    expect(await paymentRow()).toBeUndefined();
    const [{ count }] = (
      await client.query<{ count: number }>(
        `select count(*)::int as count from deleted_record where table_name = 'organization_payment_merchant'`,
      )
    ).rows;
    expect(count).toBe(1);
  });

  it('資料庫拒絕只有部分發票特店欄位的列', async () => {
    await expect(
      client.exec(
        `insert into organization_invoice_setting (organization_id, invoice_merchant_id) values ('org', '3002607')`,
      ),
    ).rejects.toThrow(/organization_invoice_setting_merchant_complete/);
  });

  it('異動紀錄記特店編號與金鑰更新時間，不記金鑰', async () => {
    await service.setMerchant('org', 'payment', credentials);
    const before = (await paymentRow())!;
    await service.setMerchant('org', 'payment', {
      merchantId: '2000132',
      hashKey: '5294y06JbISpM5x9',
      hashIv: 'v77hoKGq4kWxNNIS',
    });
    const after = (await paymentRow())!;

    expect(diffAuditRows(before, after)).toEqual({
      paymentMerchantId: { before: '3002607', after: '2000132' },
      paymentCredentialsUpdatedAt: {
        before: before.paymentCredentialsUpdatedAt,
        after: after.paymentCredentialsUpdatedAt,
      },
    });

    await service.setMerchant('org', 'invoice', credentials);
    const invoice = (await invoiceRow())!;
    expect(diffAuditRows(undefined, invoice)).toEqual({
      invoiceMerchantId: { before: null, after: '3002607' },
      invoiceCredentialsUpdatedAt: {
        before: null,
        after: invoice.invoiceCredentialsUpdatedAt,
      },
    });
  });

  it.each([
    ['payment', paymentRow, 'paymentMerchant'],
    ['invoice', invoiceRow, 'invoiceSetting'],
  ] as const)(
    '%s 特店編號不變、只換金鑰也會留下異動紀錄',
    async (kind, rowOf, scope) => {
      await service.setMerchant('org', kind, credentials);
      const before = await rowOf();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.setMerchant('org', kind, {
        ...credentials,
        hashKey: '5294y06JbISpM5x9',
      });
      const after = await rowOf();

      const changes = diffAuditRows(
        before,
        after,
        AUDIT_IGNORED_COLUMNS[scope],
      );
      expect(Object.keys(changes)).toEqual([`${kind}CredentialsUpdatedAt`]);
    },
  );

  it('門市不存在時回 404', async () => {
    const notFound = { response: { code: 'organizationNotFound' } };

    await expect(service.merchants('missing')).rejects.toMatchObject(notFound);
    await expect(
      service.setMerchant('missing', 'payment', credentials),
    ).rejects.toMatchObject(notFound);
    await expect(
      service.removeMerchant('missing', 'invoice'),
    ).rejects.toMatchObject(notFound);
  });

  it('沒有設定時統編與稅籍日期都是 null', async () => {
    expect(await service.taxRegistration('org')).toEqual({
      taxId: null,
      taxSuspendedFrom: null,
      taxResumedOn: null,
      taxDeregisteredOn: null,
    });
  });

  it('統編與稅籍日期可在發票特店之前或之後設定，不動到特店與金鑰', async () => {
    const registration = {
      taxId: '22099131',
      taxSuspendedFrom: '2027-03-01',
      taxResumedOn: null,
      taxDeregisteredOn: null,
    };
    expect(await service.setTaxRegistration('org', registration)).toEqual(
      registration,
    );
    expect(await service.taxRegistration('org')).toEqual(registration);
    expect((await invoiceRow())!.invoiceMerchantId).toBeNull();

    await service.setMerchant('org', 'invoice', credentials);
    const before = (await invoiceRow())!;
    const resumed = { ...registration, taxResumedOn: '2027-06-01' };
    await service.setTaxRegistration('org', resumed);
    const after = (await invoiceRow())!;

    expect(await service.taxRegistration('org')).toEqual(resumed);
    expect(after).toMatchObject({
      invoiceMerchantId: before.invoiceMerchantId,
      invoiceCredentialsUpdatedAt: before.invoiceCredentialsUpdatedAt,
    });
    expect(diffAuditRows(before, after)).toEqual({
      taxResumedOn: { before: null, after: '2027-06-01' },
    });
  });

  it('移除發票特店後保留統編與稅籍日期', async () => {
    const registration = {
      taxId: '22099131',
      taxSuspendedFrom: null,
      taxResumedOn: null,
      taxDeregisteredOn: '2027-12-31',
    };
    await service.setMerchant('org', 'invoice', credentials);
    await service.setTaxRegistration('org', registration);
    await service.removeMerchant('org', 'invoice');

    expect(await service.taxRegistration('org')).toEqual(registration);
  });
});
