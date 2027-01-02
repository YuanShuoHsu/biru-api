import { createHash, randomUUID } from 'node:crypto';

import { hashPassword, symmetricEncrypt } from 'better-auth/crypto';

import { statutoryLeaveTypeSeeds } from '../src/attendance/statutory-leave-types.js';
import { platformDateString } from '../src/common/constants/timezone.js';
import * as schema from '../src/db/schema/index.js';
import { newQrSecret } from '../src/orders/order-qr-token.js';

const ACCOUNTS = {
  PLATFORM_ADMIN: { role: 'admin', memberRole: null },
  OWNER: { role: 'user', memberRole: 'owner' },
  ADMIN: { role: 'user', memberRole: 'admin' },
  MEMBER: { role: 'user', memberRole: 'member' },
  CUSTOMER: { role: 'user', memberRole: null },
} as const satisfies Record<
  string,
  { role: schema.UserRole; memberRole: schema.MemberRole | null }
>;

// biru-admin 的 e2e/auth.ts 以同樣的推導從密碼算出 TOTP，兩邊要一起改
const totpSecret = (password: string) =>
  createHash('sha256')
    .update(`biru-e2e-totp:${password}`)
    .digest('hex')
    .slice(0, 32);

const PREPAID_TICKET_COUNT = 50;
const PREPAID_SET_COUNT = 2;

// biru-admin 的電腦版與平板版測試共用資料庫，各結案一筆
const UNMATCHED_PAYMENTS = ['DESKTOP', 'TABLET'];

// 同樣各登記一期分潤的付款；分潤 10%
const PARTNER_SETTLEMENTS = ['DESKTOP', 'TABLET'];
const PARTNER_ORDER_TOTALS = [100_000, 200_000];

// 測試環境連不到 Google，biru 用 Google 註冊的會員直接寫進資料庫；每個瀏覽器的每次重試各用一位
const GOOGLE_MEMBERS = ['mobile-chrome', 'mobile-safari'].flatMap((project) =>
  [0, 1].map((retry) => `google-${project}-${retry}`),
);

// 測試環境不跑排程，寄到一半的會員通知信直接寫進資料庫；biru-admin 的每個瀏覽器的每次重試各停止一封
const SENDING_CAMPAIGNS = ['desktop', 'tablet'].flatMap((project) =>
  [0, 1].map((retry) => `${project}-${retry}`),
);

const requiredEnv = [
  'DATABASE_URL',
  'BETTER_AUTH_SECRET',
  ...Object.keys(ACCOUNTS).flatMap((key) => [
    `E2E_${key}_EMAIL`,
    `E2E_${key}_PASSWORD`,
  ]),
];

const localized = (name: string) =>
  Object.fromEntries(
    schema.languagesEnum.enumValues.map((language) => [language, name]),
  );

async function main() {
  const missing = requiredEnv.filter((name) => !process.env[name]);
  if (missing.length)
    throw new Error(`Missing environment variables: ${missing.join(', ')}`);

  // 必須動態載入：靜態 import 會先讓 dotenv 讀進 .env 的 DATABASE_URL，上面的檢查就形同虛設
  const { db } = await import('../src/db/index.js');

  try {
    await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: schema.organization.id })
        .from(schema.organization)
        .limit(1);
      if (existing.length)
        throw new Error(
          'Refusing to seed: the database already has an organization. seed-e2e only runs on an empty database.',
        );

      const now = new Date();
      const organizationId = randomUUID();
      await tx.insert(schema.organization).values({
        id: organizationId,
        name: 'E2E Store',
        slug: 'e2e-store',
        createdAt: now,
        addressCountry: 'TW',
        addressRegion: '臺北市',
        addressLocality: '中正區',
        streetAddress: '重慶南路一段 122 號',
        openingHours: 'Mo-Su 00:00-00:00',
        allowLocalPricing: true,
        driveThruEnabled: true,
      });
      await tx
        .insert(schema.organizationOperatingType)
        .values({ organizationId, operatingType: 'direct' });
      await tx
        .insert(schema.organizationQrSecret)
        .values({ organizationId, secret: newQrSecret() });
      await tx
        .insert(schema.cashDevice)
        .values({ id: randomUUID(), organizationId, name: 'E2E cash device' });
      await tx
        .insert(schema.attendanceLeaveType)
        .values(statutoryLeaveTypeSeeds(organizationId));
      const year = Number(platformDateString(now).slice(0, 4));
      // 一月的測試會排去年十二月的班
      await tx.insert(schema.statutoryHoliday).values(
        [year - 1, year, year + 1].map((holidayYear) => ({
          date: `${holidayYear}-01-01`,
          name: '開國紀念日',
        })),
      );

      const customerId = randomUUID();
      const memberId = randomUUID();
      for (const [key, { role, memberRole }] of Object.entries(ACCOUNTS)) {
        const userId =
          { CUSTOMER: customerId, MEMBER: memberId }[key] ?? randomUUID();
        const lastName = key.toLowerCase().replace('_', ' ');
        const password = process.env[`E2E_${key}_PASSWORD`]!;
        const twoFactorEnabled = role === 'admin' || memberRole !== null;
        await tx.insert(schema.user).values({
          id: userId,
          name: `E2E ${lastName}`,
          email: process.env[`E2E_${key}_EMAIL`]!.toLowerCase(),
          emailVerified: true,
          role,
          firstName: 'E2E',
          lastName,
          twoFactorEnabled,
        });
        await tx.insert(schema.account).values({
          id: randomUUID(),
          accountId: userId,
          providerId: 'credential',
          userId,
          password: await hashPassword(password),
        });
        if (twoFactorEnabled)
          await tx.insert(schema.twoFactor).values({
            id: randomUUID(),
            userId,
            secret: await symmetricEncrypt({
              key: process.env.BETTER_AUTH_SECRET!,
              data: totpSecret(password),
            }),
            backupCodes: await symmetricEncrypt({
              key: process.env.BETTER_AUTH_SECRET!,
              data: JSON.stringify([]),
            }),
          });
        if (memberRole)
          await tx.insert(schema.member).values({
            id: randomUUID(),
            organizationId,
            userId,
            role: memberRole,
            createdAt: now,
          });
      }

      const recipients = await tx
        .select({ userId: schema.user.id })
        .from(schema.user);
      for (const name of SENDING_CAMPAIGNS) {
        const emailCampaignId = randomUUID();
        await tx.insert(schema.emailCampaign).values({
          id: emailCampaignId,
          body: localized('E2E'),
          scheduledAt: now,
          status: 'sending',
          subject: localized(`E2E sending ${name}`),
        });
        await tx.insert(schema.emailCampaignDelivery).values(
          recipients.map(({ userId }, index) => ({
            id: randomUUID(),
            emailCampaignId,
            userId,
            ...(index === 0 && {
              attempts: 1,
              claimedAt: now,
              status: 'sent' as const,
            }),
          })),
        );
      }

      // 先給密碼，測試才能登入，登入後自己拿掉
      const googleMemberPassword = await hashPassword(
        process.env.E2E_CUSTOMER_PASSWORD!,
      );
      for (const name of GOOGLE_MEMBERS) {
        const userId = randomUUID();
        await tx.insert(schema.user).values({
          id: userId,
          name: 'E2E google',
          email: `${name}@e2e.test`,
          emailVerified: true,
          firstName: 'E2E',
          lastName: 'google',
        });
        await tx.insert(schema.account).values([
          {
            id: randomUUID(),
            accountId: userId,
            providerId: 'credential',
            userId,
            password: googleMemberPassword,
          },
          {
            id: randomUUID(),
            accountId: name,
            providerId: 'google',
            userId,
          },
        ]);
      }

      const menuId = randomUUID();
      await tx.insert(schema.menu).values({
        id: menuId,
        organizationId,
        name: localized('E2E Store'),
      });

      const catalogSectionId = randomUUID();
      await tx
        .insert(schema.catalogSection)
        .values({ id: catalogSectionId, name: localized('Coffee') });

      const items = [
        { name: 'Latte', price: '120' },
        { name: 'Americano', price: '90' },
        { name: 'Cookie', price: '50' },
      ].map((item, sortOrder) => ({ ...item, id: randomUUID(), sortOrder }));
      const [latte, americano, cookie] = items;
      await tx.insert(schema.catalogItem).values(
        items.map(({ id, name, price, sortOrder }) => ({
          id,
          catalogSectionId,
          name: localized(name),
          suggestedPrice: price,
          sortOrder,
        })),
      );
      const listings = items.map(({ id, price }) => ({
        id: randomUUID(),
        catalogItemId: id,
        price,
      }));
      await tx.insert(schema.menuItem).values(
        listings.map(({ id, catalogItemId }) => ({
          id,
          menuId,
          catalogItemId,
        })),
      );
      await tx.insert(schema.offer).values(
        listings.map(({ id, price }) => ({
          id: randomUUID(),
          menuItemId: id,
          price,
        })),
      );
      await tx.insert(schema.catalogItemAddOn).values({
        id: randomUUID(),
        catalogItemId: latte.id,
        addOnCatalogItemId: cookie.id,
      });

      const catalogModifierGroupId = randomUUID();
      await tx.insert(schema.catalogModifierGroup).values({
        id: catalogModifierGroupId,
        displayName: localized('Milk'),
        minSelectionCount: 1,
        maxSelectionCount: 1,
      });
      await tx.insert(schema.catalogModifier).values([
        {
          id: randomUUID(),
          catalogModifierGroupId,
          displayName: localized('Whole milk'),
          priceAdjustment: '0',
          sortOrder: 0,
        },
        {
          id: randomUUID(),
          catalogModifierGroupId,
          displayName: localized('Oat milk'),
          priceAdjustment: '15',
          sortOrder: 1,
        },
      ]);
      await tx.insert(schema.catalogItemModifierGroup).values(
        [latte, americano].map(({ id }) => ({
          id: randomUUID(),
          catalogItemId: id,
          catalogModifierGroupId,
        })),
      );

      const prepaidPlanId = randomUUID();
      const prepaidPlanName = 'Latte prepaid 5 + 1';
      await tx.insert(schema.prepaidPlan).values({
        id: prepaidPlanId,
        name: localized(prepaidPlanName),
        catalogItemId: latte.id,
        paidQuantity: 5,
        giftQuantity: 1,
        unitPrice: latte.price,
      });
      await tx
        .insert(schema.prepaidSetting)
        .values({ invoiceOrganizationId: organizationId })
        .onConflictDoUpdate({
          target: schema.prepaidSetting.id,
          set: { invoiceOrganizationId: organizationId },
        });
      // 發券要經過綠界，測試用的券直接寫進資料庫；放在一年前，不影響當期報表
      const prepaidOrderId = randomUUID();
      const purchasedAt = new Date(now);
      // 台北已經跨年時，機器的 UTC 還在前一年，要從機器的年份減
      purchasedAt.setFullYear(purchasedAt.getFullYear() - 1);
      await tx.insert(schema.order).values({
        id: prepaidOrderId,
        sellerId: organizationId,
        confirmationNumber: 'E2EPREPAID',
        customer: { name: 'E2E customer' },
        locale: 'zh-TW',
        mode: 'pickup',
        createdAt: purchasedAt,
        orderDate: purchasedAt,
        orderNumber: '1',
        orderStatus: 'OrderDelivered',
        paymentDate: purchasedAt,
        paymentMethod: 'Credit',
        prepaidPlanId,
        subtotal: (PREPAID_TICKET_COUNT * Number(latte.price)).toFixed(2),
        userId: customerId,
      });
      await tx.insert(schema.orderItem).values({
        id: randomUUID(),
        menuItemId: prepaidPlanId,
        menuItemName: prepaidPlanName,
        orderId: prepaidOrderId,
        orderQuantity: PREPAID_TICKET_COUNT,
        unitPrice: latte.price,
      });
      await tx.insert(schema.prepaidPurchase).values({
        orderId: prepaidOrderId,
        setQuantity: PREPAID_SET_COUNT,
        giftQuantity: 0,
        issuedAt: purchasedAt,
      });
      await tx.insert(schema.prepaidTicket).values(
        Array.from({ length: PREPAID_TICKET_COUNT }, (_, index) => ({
          id: randomUUID(),
          orderId: prepaidOrderId,
          setNumber:
            Math.floor((index * PREPAID_SET_COUNT) / PREPAID_TICKET_COUNT) + 1,
          ticketNo: `E2E${String(index + 1).padStart(5, '0')}`,
          type: 'paid' as const,
        })),
      );

      // 已付款但綠界拒絕發行的預購。會員測試都用 CUSTOMER，這筆不掛在他名下；剛查過，排程才不會在測試中重送
      const unissuedOrderId = randomUUID();
      await tx.insert(schema.order).values({
        id: unissuedOrderId,
        sellerId: organizationId,
        confirmationNumber: 'E2ENOTISSUED',
        customer: { name: 'E2E member' },
        locale: 'zh-TW',
        mode: 'pickup',
        createdAt: purchasedAt,
        orderDate: purchasedAt,
        orderNumber: String(UNMATCHED_PAYMENTS.length + 2),
        orderStatus: 'OrderDelivered',
        paymentDate: purchasedAt,
        paymentMethod: 'Credit',
        prepaidPlanId,
        subtotal: latte.price,
        userId: memberId,
      });
      await tx.insert(schema.orderItem).values({
        id: randomUUID(),
        menuItemId: prepaidPlanId,
        menuItemName: prepaidPlanName,
        orderId: unissuedOrderId,
        orderQuantity: 1,
        unitPrice: latte.price,
      });
      await tx.insert(schema.prepaidPurchase).values({
        orderId: unissuedOrderId,
        giftQuantity: 0,
        issueCheckedAt: now,
        issueError: 'E2E rejected',
      });
      // 自備杯 5 元券要兌換預購券才會建立，兌換要經過綠界
      await tx.insert(schema.coupon).values({
        id: 'own-cup',
        code: 'OWNCUP5',
        discountType: 'fixed',
        discountValue: '5.00',
        issueTrigger: 'ownCup',
      });

      // 改成等店主退款要靠排程，測試環境不跑，直接寫進資料庫
      for (const [index, name] of UNMATCHED_PAYMENTS.entries()) {
        const orderId = randomUUID();
        const merchantTradeNo = `E2EUNMATCHED${name}`;
        await tx.insert(schema.order).values({
          id: orderId,
          sellerId: organizationId,
          confirmationNumber: `E2E${name}`,
          customer: { name: `E2E unmatched ${name}` },
          locale: 'zh-TW',
          mode: 'pickup',
          createdAt: purchasedAt,
          orderDate: purchasedAt,
          orderNumber: String(index + 2),
          orderStatus: 'OrderCancelled',
          paymentMethod: 'Jkopay',
          subtotal: '100.00',
        });
        await tx.insert(schema.ecpayPaymentAttempt).values({
          merchantTradeNo,
          orderId,
          integration: 'aio',
          createdAt: purchasedAt,
          paidAmount: '100.00',
          paidAt: purchasedAt,
          refundReason: 'cancelled',
          refundStatus: 'manual',
          tradeNo: `E2ETRADE${name}`,
        });
        await tx.insert(schema.ecpayCallbackLog).values({
          id: randomUUID(),
          createdAt: purchasedAt,
          endpoint: 'return',
          handled: true,
          macValid: true,
          merchantTradeNo,
          rawBody: {},
        });
      }

      // 分潤結算只由月初的排程產生，也直接寫進資料庫
      const commissionPlanId = randomUUID();
      const commissionTerms = {
        commissionType: 'percentage' as const,
        commissionValue: '10',
      };
      await tx.insert(schema.partnerCommissionPlan).values({
        id: commissionPlanId,
        name: 'E2E settled plan',
        ...commissionTerms,
      });
      for (const name of PARTNER_SETTLEMENTS) {
        const partnerId = randomUUID();
        const couponId = randomUUID();
        const settlementId = randomUUID();
        await tx.insert(schema.partner).values({
          id: partnerId,
          commissionPlanId,
          name: `E2E settled ${name}`,
        });
        await tx.insert(schema.coupon).values({
          id: couponId,
          code: `E2ESETTLED${name}`,
          discountType: 'fixed',
          discountValue: '20',
          issueTrigger: 'partner',
          perUserLimit: 1,
        });
        await tx.insert(schema.partnerCode).values({ couponId, partnerId });
        const orders = PARTNER_ORDER_TOTALS.map((total, index) => ({
          commission: total / 10,
          confirmationNumber: `E2EPARTNER${name}${index + 1}`,
          id: randomUUID(),
          total,
        }));
        await tx.insert(schema.order).values(
          orders.map(({ confirmationNumber, id, total }) => ({
            id,
            sellerId: organizationId,
            confirmationNumber,
            couponId,
            customer: { name: `E2E settled ${name}` },
            locale: 'zh-TW' as const,
            mode: 'counter' as const,
            createdAt: purchasedAt,
            orderDate: purchasedAt,
            orderNumber: confirmationNumber,
            orderStatus: 'OrderDelivered' as const,
            paymentDate: purchasedAt,
            paymentMethod: 'Cash' as const,
            subtotal: total.toFixed(2),
          })),
        );
        await tx.insert(schema.partnerOrder).values(
          orders.map(({ id }) => ({
            orderId: id,
            couponId,
            isNewCustomer: false,
            ...commissionTerms,
          })),
        );
        await tx.insert(schema.partnerSettlement).values({
          id: settlementId,
          carriedOver: 0,
          clawback: 0,
          commission: orders.reduce(
            (sum, { commission }) => sum + commission,
            0,
          ),
          month: platformDateString(purchasedAt).slice(0, 7),
          partnerId,
        });
        await tx.insert(schema.partnerSettlementItem).values(
          orders.map(({ commission, id }) => ({
            settlementId,
            orderId: id,
            amount: commission,
          })),
        );
      }

      const OPENING_STOCK = '10000';
      const ingredients = await tx
        .insert(schema.ingredient)
        .values(
          [
            { name: 'Espresso beans', unitCode: 'GRM' as const },
            { name: 'Whole milk', unitCode: 'MLT' as const },
            { name: 'Oat milk', unitCode: 'MLT' as const },
          ].map(({ name, unitCode }, sortOrder) => ({
            id: randomUUID(),
            organizationId,
            name: localized(name),
            unitCode,
            inventoryLevel: OPENING_STOCK,
            sortOrder,
          })),
        )
        .returning({ id: schema.ingredient.id });
      await tx.insert(schema.inventoryTransaction).values(
        ingredients.map(({ id }) => ({
          id: randomUUID(),
          ingredientId: id,
          openingStock: true,
          organizationId,
          quantity: OPENING_STOCK,
          unitCost: null,
        })),
      );
    });

    console.log('Seeded organization e2e-store');
  } finally {
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
