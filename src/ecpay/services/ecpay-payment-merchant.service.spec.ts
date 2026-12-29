import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import {
  BRAND_CREDENTIALS,
  createMerchantSettings,
  createPaymentMerchants,
  createTicketPaymentMerchants,
  STORE_CREDENTIALS,
  TICKET_CREDENTIALS,
} from '../../../test/ecpay-merchants.js';
import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { EcpayController } from '../ecpay.controller.js';
import { encryptData } from '../utils/ecpay.js';

import { EcpayBaseService } from './ecpay-base.service.js';
import { EcpayEmbeddedService } from './ecpay-embedded.service.js';
import type { EcpayMerchantsService } from './ecpay-merchants.service.js';
import type {
  EcpayCredentials,
  EcpayPaymentMerchantService,
} from './ecpay-payment-merchant.service.js';

const STORE_UNAVAILABLE = {
  status: 400,
  response: { code: 'onlinePaymentUnavailableForStore' },
};

describe('EcpayPaymentMerchantService（PGlite）', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let merchants: EcpayMerchantsService;
  let production: EcpayPaymentMerchantService;
  let test: EcpayPaymentMerchantService;

  const setOperatingType = (organizationId: string, type: string) =>
    client.query(
      `insert into organization_operating_type (organization_id, operating_type) values ($1, $2)
       on conflict (organization_id) do update set operating_type = excluded.operating_type`,
      [organizationId, type],
    );

  const setStoreMerchant = (organizationId: string) =>
    merchants.setMerchant(organizationId, 'payment', STORE_CREDENTIALS);

  const insertAttempt = (
    merchantTradeNo: string,
    integration: 'aio' | 'embedded',
    merchantId: string | null,
  ) =>
    client.query(
      `insert into ecpay_payment_attempt (merchant_trade_no, order_id, integration, merchant_id) values ($1, 'o1', $2, $3)`,
      [merchantTradeNo, integration, merchantId],
    );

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
    merchants = createMerchantSettings(db);
    production = createPaymentMerchants(db);
    test = createPaymentMerchants(db, 'Test');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate organization, deleted_record, "order", ecpay_payment_merchant cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal) values
        ('o1', '{"name":"客人"}', 'counter', '1', 'Credit', 'org', 100);
    `);
  });

  describe('forOrder', () => {
    it.each([
      ['direct', false, BRAND_CREDENTIALS, null],
      ['direct', true, STORE_CREDENTIALS, STORE_CREDENTIALS.merchantId],
      ['franchise', true, STORE_CREDENTIALS, STORE_CREDENTIALS.merchantId],
    ] as const)(
      '%s 門市，有自己的特店：%s',
      async (operatingType, hasMerchant, credentials, storeMerchantId) => {
        await setOperatingType('org', operatingType);
        if (hasMerchant) await setStoreMerchant('org');

        await expect(production.forOrder('o1')).resolves.toEqual({
          credentials,
          storeMerchantId,
        });
      },
    );

    it('加盟門市沒有自己的特店時不能付款，不退回品牌特店', async () => {
      await setOperatingType('org', 'franchise');

      await expect(production.forOrder('o1')).rejects.toMatchObject(
        STORE_UNAVAILABLE,
      );
      await expect(test.forOrder('o1')).rejects.toMatchObject(
        STORE_UNAVAILABLE,
      );
    });

    it('未分類門市有自己的特店也不能付款', async () => {
      await setStoreMerchant('org');

      await expect(production.forOrder('o1')).rejects.toMatchObject(
        STORE_UNAVAILABLE,
      );
    });

    it('測試環境照經營型態擋，但一律用環境變數的測試帳號', async () => {
      await setOperatingType('org', 'franchise');
      await setStoreMerchant('org');

      await expect(test.forOrder('o1')).resolves.toEqual({
        credentials: BRAND_CREDENTIALS,
        storeMerchantId: null,
      });
    });

    it('預購方案只能用品牌特店收款', async () => {
      await setOperatingType('org', 'direct');
      await client.exec(`
        insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
        insert into prepaid_plan (id, name, catalog_item_id, unit_price, paid_quantity, gift_quantity) values ('plan', '{"zh-TW":"買五送一"}', 'latte', 100, 5, 1);
        update "order" set prepaid_plan_id = 'plan' where id = 'o1';
      `);

      await expect(production.forOrder('o1')).resolves.toMatchObject({
        storeMerchantId: null,
      });

      await setStoreMerchant('org');

      await expect(production.forOrder('o1')).rejects.toMatchObject(
        STORE_UNAVAILABLE,
      );
    });

    it.each(['Production', 'Test'] as const)(
      '%s 有獨立的票券特店時，預購方案用它收款與查詢，其他訂單照舊',
      async (mode) => {
        const withTicket = createTicketPaymentMerchants(db, mode);
        await setOperatingType('org', 'direct');

        await expect(withTicket.forOrder('o1')).resolves.toEqual({
          credentials: BRAND_CREDENTIALS,
          storeMerchantId: null,
        });

        await client.exec(`
          insert into catalog_item (id, name) values ('mocha', '{"zh-TW":"摩卡"}');
          insert into prepaid_plan (id, name, catalog_item_id, unit_price, paid_quantity, gift_quantity) values ('mocha-plan', '{"zh-TW":"買五送一"}', 'mocha', 100, 5, 1);
          update "order" set prepaid_plan_id = 'mocha-plan' where id = 'o1';
        `);
        const { credentials, storeMerchantId } =
          await withTicket.forOrder('o1');
        await insertAttempt('ticket', 'embedded', storeMerchantId);
        await insertAttempt('meal', 'embedded', null);

        expect(credentials).toEqual(TICKET_CREDENTIALS);
        await expect(withTicket.forTrade('ticket')).resolves.toEqual(
          TICKET_CREDENTIALS,
        );
        await expect(withTicket.forTrade('meal')).resolves.toEqual(
          BRAND_CREDENTIALS,
        );
        await expect(
          withTicket.forNotification({
            MerchantID: TICKET_CREDENTIALS.merchantId,
            MerchantTradeNo: 'ticket',
          }),
        ).resolves.toEqual(TICKET_CREDENTIALS);
        await expect(
          withTicket.forNotification({
            MerchantID: BRAND_CREDENTIALS.merchantId,
            MerchantTradeNo: 'ticket',
          }),
        ).resolves.toBeNull();

        // 拿掉設定後，正式環境仍以存下的金鑰查舊交易
        await expect(production.forTrade('ticket')).resolves.toEqual(
          TICKET_CREDENTIALS,
        );

        await client.exec(`
          update "order" set prepaid_plan_id = null;
          delete from prepaid_plan where id = 'mocha-plan';
          delete from catalog_item where id = 'mocha';
        `);
      },
    );

    it('訂單不存在時回 404', async () => {
      await expect(production.forOrder('missing')).rejects.toMatchObject({
        status: 404,
      });
    });
  });

  describe('forTrade', () => {
    it('以付款當時的特店查回金鑰，門市之後換成別的特店或移除都一樣', async () => {
      await setStoreMerchant('org');
      await insertAttempt('store', 'aio', STORE_CREDENTIALS.merchantId);
      await insertAttempt('brand', 'aio', null);

      await merchants.setMerchant('org', 'payment', {
        ...STORE_CREDENTIALS,
        merchantId: '2000214',
        hashKey: 'a1a1a1a1a1a1a1a1',
      });
      await expect(production.forTrade('store')).resolves.toEqual(
        STORE_CREDENTIALS,
      );

      await merchants.removeMerchant('org', 'payment');
      await expect(production.forTrade('store')).resolves.toEqual(
        STORE_CREDENTIALS,
      );
      await expect(production.forTrade('brand')).resolves.toEqual(
        BRAND_CREDENTIALS,
      );
    });

    it('兩間門市用同一個特店時金鑰只有一份，更新後都用新的', async () => {
      await client.exec(`
        insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
          ('org-2', 'Biru 2', 'biru-2', now(), 'TW', '桃園市', '大園區', '中正東路二段');
      `);
      await setOperatingType('org', 'direct');
      await setStoreMerchant('org');
      const rotated = { ...STORE_CREDENTIALS, hashKey: 'a1a1a1a1a1a1a1a1' };
      await merchants.setMerchant('org-2', 'payment', rotated);
      await insertAttempt('store', 'aio', STORE_CREDENTIALS.merchantId);

      await expect(production.forOrder('o1')).resolves.toMatchObject({
        credentials: rotated,
      });
      await expect(production.forTrade('store')).resolves.toEqual(rotated);
    });
  });

  describe('付款通知', () => {
    const config: Record<string, string> = {
      ECPAY_BASE_RETURN_URL: 'https://api.example.com/api/ecpay/return',
      ECPAY_OPERATION_MODE: 'Production',
      NEXT_ADMIN_URL: 'https://admin.example.com',
      NEXT_URL: 'https://shop.example.com',
    };
    const configService = {
      getOrThrow: (key: string) => config[key],
    } as unknown as ConfigService;
    const base = new EcpayBaseService(configService);
    const callbackLog = {
      markFailed: vi.fn(),
      markHandled: vi.fn(),
      record: vi.fn().mockResolvedValue('log'),
    };
    const recordPaymentResult = vi.fn();
    let controller: EcpayController;

    const aio = (
      merchantTradeNo: string,
      credentials: EcpayCredentials,
      merchantId = credentials.merchantId,
    ) => {
      const body = {
        MerchantID: merchantId,
        MerchantTradeNo: merchantTradeNo,
        RtnCode: '1',
        TradeAmt: '100',
      };

      return {
        ...body,
        CheckMacValue: base.generateCheckMacValue(body, credentials),
      };
    };

    const embedded = (
      merchantTradeNo: string,
      { hashIv, hashKey, merchantId }: EcpayCredentials,
    ) => ({
      MerchantID: merchantId,
      TransCode: 1,
      Data: encryptData(
        encodeURIComponent(
          JSON.stringify({
            MerchantID: merchantId,
            RtnCode: 1,
            OrderInfo: { MerchantTradeNo: merchantTradeNo, TradeAmt: 100 },
          }),
        ),
        hashKey,
        hashIv,
      ),
    });

    beforeEach(async () => {
      callbackLog.record.mockClear();
      recordPaymentResult.mockReset().mockResolvedValue('handled');
      controller = new EcpayController(
        base,
        callbackLog as never,
        {} as never,
        new EcpayEmbeddedService(configService, {} as HttpService),
        {} as never,
        {} as never,
        {
          findPaymentReturnUrl: () => Promise.resolve(null),
          isEmbeddedPaymentAttempt: (merchantTradeNo: string) =>
            Promise.resolve(merchantTradeNo.startsWith('embedded')),
          recordPaymentResult,
        } as never,
        production,
        {} as never,
        {} as never,
        configService,
      );
      await setStoreMerchant('org');
      await insertAttempt('aio-store', 'aio', STORE_CREDENTIALS.merchantId);
      await insertAttempt('aio-brand', 'aio', null);
      await insertAttempt(
        'embedded-store',
        'embedded',
        STORE_CREDENTIALS.merchantId,
      );
      await insertAttempt('embedded-brand', 'embedded', null);
    });

    it.each([
      ['aio-store', STORE_CREDENTIALS],
      ['aio-brand', BRAND_CREDENTIALS],
    ])('全方位金流 %s 以付款當時的特店驗簽', async (tradeNo, credentials) => {
      await expect(controller.return(aio(tradeNo, credentials))).resolves.toBe(
        '1|OK',
      );
      expect(recordPaymentResult).toHaveBeenCalledOnce();
    });

    it.each([
      ['門市的交易用品牌特店簽', aio('aio-store', BRAND_CREDENTIALS)],
      ['品牌的交易用門市特店簽', aio('aio-brand', STORE_CREDENTIALS)],
      [
        '簽章正確但特店編號是別人的',
        aio('aio-store', STORE_CREDENTIALS, BRAND_CREDENTIALS.merchantId),
      ],
      ['找不到付款嘗試', aio('unknown', BRAND_CREDENTIALS)],
    ])('%s時拒絕並記下驗簽失敗', async (_, body) => {
      await expect(controller.return(body)).resolves.toBe('0|FAIL');
      expect(recordPaymentResult).not.toHaveBeenCalled();
      expect(callbackLog.record).toHaveBeenCalledWith(
        expect.objectContaining({
          macValid: false,
          merchantTradeNo: body.MerchantTradeNo,
        }),
      );
    });

    it.each([
      ['embedded-store', STORE_CREDENTIALS],
      ['embedded-brand', BRAND_CREDENTIALS],
    ])('站內付 %s 以付款當時的特店解密', async (tradeNo, credentials) => {
      await expect(
        controller.embeddedReturn(embedded(tradeNo, credentials)),
      ).resolves.toBe('1|OK');
      expect(recordPaymentResult).toHaveBeenCalledOnce();
    });

    it.each([
      [
        '門市特店冒用品牌交易編號',
        embedded('embedded-brand', STORE_CREDENTIALS),
      ],
      ['品牌特店帶門市交易編號', embedded('embedded-store', BRAND_CREDENTIALS)],
      [
        '沒設定過的特店',
        embedded('embedded-store', { ...STORE_CREDENTIALS, merchantId: '999' }),
      ],
    ])('站內付%s時拒絕', async (_, body) => {
      await expect(controller.embeddedReturn(body)).resolves.toBe('0|FAIL');
      expect(recordPaymentResult).not.toHaveBeenCalled();
    });
  });
});
