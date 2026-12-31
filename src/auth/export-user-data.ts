// https://www.better-auth.com/docs/concepts/plugins

import { BASE_ERROR_CODES, type BetterAuthPlugin } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  sensitiveSessionMiddleware,
} from 'better-auth/api';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import * as z from 'zod';

import { decryptField } from '../common/utils/field-encryption.js';
import { withoutInvoiceBuyer } from '../common/utils/invoices.js';
import * as schema from '../db/schema/index.js';

import { authDb } from './auth-transaction.js';

const EXPORT_USER_DATA_PATH = '/export-user-data';

const USER_COLUMNS = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  image: true,
  bio: true,
  birthDate: true,
  emailSubscribed: true,
  firstName: true,
  lastName: true,
  lang: true,
  leaderboardConsentAt: true,
  leaderboardDisplay: true,
  leaderboardNickname: true,
  leaderboardNicknameMemberAvatar: true,
  leaderboardNicknameModerationStatus: true,
  nameModerationStatus: true,
  phoneNumber: true,
  phoneNumberVerified: true,
  createdAt: true,
  updatedAt: true,
} as const;

const ORDER_COLUMNS = {
  id: true,
  sellerId: true,
  mode: true,
  orderNumber: true,
  confirmationNumber: true,
  orderStatus: true,
  customer: true,
  locale: true,
  orderDate: true,
  paymentMethod: true,
  paymentMethodId: true,
  paymentDate: true,
  paymentDueDate: true,
  merchantTradeNo: true,
  tradeNo: true,
  partySize: true,
  pickupTime: true,
  readyAt: true,
  tableNumber: true,
  sharedCartId: true,
  sharedCartParticipantId: true,
  discount: true,
  ownCupDiscount: true,
  discountCode: true,
  discountCurrency: true,
  subtotal: true,
  total: true,
  amountPerPoint: true,
  createdAt: true,
  updatedAt: true,
} as const;

const ORDER_ITEM_COLUMNS = {
  id: true,
  menuItemName: true,
  orderQuantity: true,
  unitPrice: true,
  prepaidUnitPrice: true,
  staffBenefit: true,
  staffBenefitUnitPrice: true,
  treatDiscount: true,
  promotions: true,
  priceCurrency: true,
  discount: true,
  addOns: true,
  modifiers: true,
  servingTemperatureLevel: true,
  sweetnessLevel: true,
  participantNickname: true,
  participantAvatar: true,
  createdAt: true,
} as const;

const PREPAID_PURCHASE_COLUMNS = {
  issuedAt: true,
  escrowExpiresOn: true,
} as const;

const PREPAID_TICKET_COLUMNS = {
  id: true,
  setNumber: true,
  type: true,
  status: true,
  ticketNo: true,
  redeemedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const INVOICE_COLUMNS = {
  type: true,
  carrierType: true,
  carrierNum: true,
  email: true,
  customerIdentifier: true,
  customerName: true,
  customerAddr: true,
  donateCode: true,
  status: true,
  invoiceNumber: true,
  invoiceDate: true,
  randomNumber: true,
  voidedAt: true,
  createdAt: true,
} as const;

const ORDER_REVIEW_COLUMNS = {
  orderId: true,
  organizationId: true,
  rating: true,
  comment: true,
  reply: true,
  repliedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const POINT_TRANSACTION_COLUMNS = {
  id: true,
  organizationId: true,
  orderId: true,
  userCouponId: true,
  type: true,
  points: true,
  remainingPoints: true,
  expiresAt: true,
  note: true,
  createdAt: true,
} as const;

const USER_COUPON_COLUMNS = {
  id: true,
  source: true,
  memberTier: true,
  sourceOrderId: true,
  orderId: true,
  usedAt: true,
  expiresAt: true,
  createdAt: true,
} as const;

const COUPON_COLUMNS = {
  code: true,
  discountType: true,
  discountValue: true,
  discountCurrency: true,
  freeDrink: true,
  validFrom: true,
  validThrough: true,
} as const;

const WAITLIST_TICKET_COLUMNS = {
  id: true,
  organizationId: true,
  serviceDate: true,
  prefix: true,
  number: true,
  partySize: true,
  name: true,
  phoneNumber: true,
  email: true,
  locale: true,
  status: true,
  cancelReason: true,
  calledAt: true,
  confirmedAt: true,
  endedAt: true,
  rejoinedAt: true,
  createdAt: true,
} as const;

const RESERVATION_COLUMNS = {
  id: true,
  organizationId: true,
  serviceDate: true,
  startAt: true,
  endAt: true,
  partySize: true,
  name: true,
  phoneNumber: true,
  note: true,
  status: true,
  cancelReason: true,
  keptAt: true,
  seatedAt: true,
  endedAt: true,
  createdAt: true,
} as const;

const PUSH_SUBSCRIPTION_COLUMNS = {
  id: true,
  app: true,
  lang: true,
  createdAt: true,
  updatedAt: true,
} as const;

const PUSH_SUBSCRIPTION_TARGET_COLUMNS = {
  orderId: true,
  waitlistTicketId: true,
  createdAt: true,
} as const;

const SHARED_CART_PARTICIPANT_COLUMNS = {
  id: true,
  sharedCartId: true,
  nickname: true,
  avatar: true,
  memberProfile: true,
  status: true,
  requestedAt: true,
  joinedAt: true,
} as const;

const PAYSLIP_COLUMNS = {
  id: true,
  organizationId: true,
  employeeId: true,
  employeeName: true,
  month: true,
  snapshot: true,
  publishedAt: true,
  paidOn: true,
} as const;

const userData = async (userId: string) => {
  const db = authDb();
  const [profile, accounts, sessions] = await Promise.all([
    db.query.user.findFirst({
      where: eq(schema.user.id, userId),
      columns: USER_COLUMNS,
    }),
    db.query.account.findMany({
      where: eq(schema.account.userId, userId),
      columns: { providerId: true, createdAt: true },
    }),
    db.query.session.findMany({
      where: and(
        eq(schema.session.userId, userId),
        isNull(schema.session.impersonatedBy),
      ),
      columns: {
        createdAt: true,
        updatedAt: true,
        expiresAt: true,
        userAgent: true,
        ipAddress: true,
      },
    }),
  ]);

  const [
    orders,
    orderReviews,
    pointTransactions,
    coupons,
    waitlistTickets,
    reservations,
    pushSubscriptions,
    sharedCarts,
    memberBarcodeRedemptions,
    employees,
    memberTier,
    memberTierHistory,
    customerSerials,
    customerMilestones,
    leaderboardResults,
    customerRewards,
    gameRuns,
    referralCode,
    referredBy,
    referrals,
    partnerCodeRefusals,
  ] = await Promise.all([
    db.query.order.findMany({
      where: eq(schema.order.userId, userId),
      columns: { ...ORDER_COLUMNS, tabletDeviceId: true },
      with: {
        items: { columns: ORDER_ITEM_COLUMNS },
        invoices: {
          columns: INVOICE_COLUMNS,
          where: isNull(schema.invoice.deemedSaleAmount),
        },
        prepaidPurchase: {
          columns: PREPAID_PURCHASE_COLUMNS,
          with: { tickets: { columns: PREPAID_TICKET_COLUMNS } },
        },
      },
      orderBy: schema.order.createdAt,
    }),
    db.query.orderReview.findMany({
      where: eq(schema.orderReview.userId, userId),
      columns: ORDER_REVIEW_COLUMNS,
      with: { items: { columns: { orderItemId: true, liked: true } } },
      orderBy: schema.orderReview.createdAt,
    }),
    db.query.pointTransaction.findMany({
      where: eq(schema.pointTransaction.userId, userId),
      columns: POINT_TRANSACTION_COLUMNS,
      orderBy: schema.pointTransaction.createdAt,
    }),
    db.query.userCoupon.findMany({
      where: eq(schema.userCoupon.userId, userId),
      columns: USER_COUPON_COLUMNS,
      with: { coupon: { columns: COUPON_COLUMNS } },
      orderBy: schema.userCoupon.createdAt,
    }),
    db.query.waitlistTicket.findMany({
      where: eq(schema.waitlistTicket.userId, userId),
      columns: WAITLIST_TICKET_COLUMNS,
      orderBy: schema.waitlistTicket.createdAt,
    }),
    db.query.reservation.findMany({
      where: eq(schema.reservation.userId, userId),
      columns: RESERVATION_COLUMNS,
      orderBy: schema.reservation.createdAt,
    }),
    db.query.pushSubscription.findMany({
      where: eq(schema.pushSubscription.userId, userId),
      columns: PUSH_SUBSCRIPTION_COLUMNS,
      with: { targets: { columns: PUSH_SUBSCRIPTION_TARGET_COLUMNS } },
    }),
    db.query.sharedCartParticipant.findMany({
      where: eq(schema.sharedCartParticipant.userId, userId),
      columns: SHARED_CART_PARTICIPANT_COLUMNS,
    }),
    db
      .select({
        organizationId: schema.tabletDevice.organizationId,
        usedAt: schema.memberBarcodeRedemption.createdAt,
      })
      .from(schema.memberBarcodeRedemption)
      .innerJoin(
        schema.tabletDevice,
        eq(
          schema.tabletDevice.id,
          schema.memberBarcodeRedemption.tabletDeviceId,
        ),
      )
      .where(eq(schema.memberBarcodeRedemption.userId, userId))
      .orderBy(schema.memberBarcodeRedemption.createdAt),
    db.query.attendanceEmployee.findMany({
      where: eq(schema.attendanceEmployee.userId, userId),
    }),
    db.query.memberTierStatus.findFirst({
      where: eq(schema.memberTierStatus.userId, userId),
      columns: { tier: true, qualifiedAt: true, expiresAt: true },
    }),
    db.query.memberTierHistory.findMany({
      where: eq(schema.memberTierHistory.userId, userId),
      columns: { fromTier: true, toTier: true, reason: true, createdAt: true },
      orderBy: schema.memberTierHistory.createdAt,
    }),
    db.query.customerSerial.findMany({
      where: eq(schema.customerSerial.userId, userId),
      columns: { organizationId: true, serial: true, issuedAt: true },
      orderBy: schema.customerSerial.issuedAt,
    }),
    db.query.customerMilestone.findMany({
      where: eq(schema.customerMilestone.userId, userId),
      columns: {
        organizationId: true,
        serial: true,
        orderId: true,
        reachedAt: true,
        revokedAt: true,
      },
      orderBy: schema.customerMilestone.reachedAt,
    }),
    db
      .select({
        organizationId: schema.leaderboardSettlement.organizationId,
        period: schema.leaderboardSettlement.period,
        board: schema.leaderboardSettlement.board,
        rank: schema.leaderboardSnapshot.rank,
        value: schema.leaderboardSnapshot.value,
      })
      .from(schema.leaderboardSnapshot)
      .innerJoin(
        schema.leaderboardSettlement,
        eq(
          schema.leaderboardSettlement.id,
          schema.leaderboardSnapshot.settlementId,
        ),
      )
      .where(eq(schema.leaderboardSnapshot.userId, userId))
      .orderBy(
        schema.leaderboardSettlement.period,
        schema.leaderboardSettlement.board,
      ),
    db.query.customerRewardGrant.findMany({
      where: eq(schema.customerRewardGrant.userId, userId),
      columns: { points: true, issuedAt: true, revokedAt: true },
      with: {
        coupon: { columns: { code: true } },
        referralReward: { columns: { createdAt: true } },
        milestone: { columns: { organizationId: true, serial: true } },
        settlement: {
          columns: { organizationId: true, period: true, board: true },
        },
      },
      orderBy: schema.customerRewardGrant.createdAt,
    }),
    db.query.gameRun.findMany({
      where: eq(schema.gameRun.userId, userId),
      columns: { startedAt: true, submittedAt: true, score: true },
      orderBy: schema.gameRun.startedAt,
    }),
    db.query.referralCode.findFirst({
      where: eq(schema.referralCode.userId, userId),
      columns: { code: true, createdAt: true },
    }),
    db.query.referral.findFirst({
      where: eq(schema.referral.referredUserId, userId),
      columns: { createdAt: true },
    }),
    db.query.referral.findMany({
      where: eq(schema.referral.referrerUserId, userId),
      columns: { createdAt: true },
      with: { rewards: { columns: { createdAt: true, revokedAt: true } } },
      orderBy: schema.referral.createdAt,
    }),
    db
      .select({
        code: schema.coupon.code,
        createdAt: schema.partnerCodeRefusal.createdAt,
      })
      .from(schema.partnerCodeRefusal)
      .innerJoin(
        schema.coupon,
        eq(schema.coupon.id, schema.partnerCodeRefusal.couponId),
      )
      .where(eq(schema.partnerCodeRefusal.userId, userId))
      .orderBy(schema.partnerCodeRefusal.createdAt),
  ]);

  const employeeIds = employees.map(({ id }) => id);
  const [
    shifts,
    events,
    requests,
    leaveCases,
    payslips,
    taxIdentities,
    healthChecks,
    hygieneTrainings,
    mealSignatures,
  ] = employeeIds.length
    ? await Promise.all([
        db.query.attendanceShift.findMany({
          where: inArray(schema.attendanceShift.employeeId, employeeIds),
          columns: { missingClockOutRemindedAt: false },
          orderBy: schema.attendanceShift.startsAt,
        }),
        db.query.attendanceEvent.findMany({
          where: inArray(schema.attendanceEvent.employeeId, employeeIds),
          columns: { idempotencyKey: false },
          orderBy: schema.attendanceEvent.occurredAt,
        }),
        db.query.attendanceRequest.findMany({
          where: inArray(schema.attendanceRequest.employeeId, employeeIds),
          columns: {
            counterpartEmployeeId: false,
            counterpartShiftId: false,
            reviewedBy: false,
            revocationRequestedBy: false,
          },
          orderBy: schema.attendanceRequest.startsAt,
        }),
        db.query.attendanceLeaveCase.findMany({
          where: inArray(schema.attendanceLeaveCase.employeeId, employeeIds),
          columns: { createdBy: false },
          orderBy: schema.attendanceLeaveCase.startsAt,
        }),
        db.query.payrollStatement.findMany({
          where: and(
            inArray(schema.payrollStatement.employeeId, employeeIds),
            eq(schema.payrollStatement.status, 'published'),
          ),
          columns: PAYSLIP_COLUMNS,
          orderBy: schema.payrollStatement.month,
        }),
        db.query.payrollTaxIdentity.findMany({
          where: inArray(schema.payrollTaxIdentity.employeeId, employeeIds),
        }),
        db.query.attendanceHealthCheck.findMany({
          where: inArray(schema.attendanceHealthCheck.employeeId, employeeIds),
          orderBy: schema.attendanceHealthCheck.checkedOn,
        }),
        db.query.attendanceHygieneTraining.findMany({
          where: inArray(
            schema.attendanceHygieneTraining.employeeId,
            employeeIds,
          ),
          orderBy: schema.attendanceHygieneTraining.trainedOn,
        }),
        db.query.staffMealSignature.findMany({
          where: inArray(schema.staffMealSignature.employeeId, employeeIds),
          orderBy: schema.staffMealSignature.signedAt,
        }),
      ])
    : [[], [], [], [], [], [], [], [], []];

  return {
    exportedAt: new Date(),
    profile,
    accounts,
    sessions,
    orders: orders.map(({ customer, invoices, tabletDeviceId, ...row }) =>
      tabletDeviceId
        ? { ...row, invoices: invoices.map(withoutInvoiceBuyer) }
        : { ...row, customer, invoices },
    ),
    orderReviews,
    pointTransactions,
    memberTier: memberTier ?? { tier: 'starter' },
    memberTierHistory,
    customerSerials,
    customerMilestones,
    leaderboardResults,
    customerRewards,
    gameRuns,
    referral: {
      code: referralCode?.code ?? null,
      referredAt: referredBy?.createdAt ?? null,
      referrals,
    },
    coupons,
    partnerCodeRefusals,
    waitlistTickets,
    reservations,
    pushSubscriptions,
    sharedCarts,
    memberBarcodeRedemptions,
    employment: {
      employees,
      shifts,
      events,
      requests,
      leaveCases,
      healthChecks,
      hygieneTrainings,
      mealSignatures,
      payslips,
      taxIdentities: taxIdentities.map((identity) => ({
        employeeId: identity.employeeId,
        taxId: decryptField(identity.encryptedTaxId),
        address: decryptField(identity.encryptedAddress),
        residenceCountryCode: identity.residenceCountryCode,
        foreignTaxId:
          identity.encryptedForeignTaxId &&
          decryptField(identity.encryptedForeignTaxId),
        updatedAt: identity.updatedAt,
      })),
    },
  };
};

export const exportUserData = () =>
  ({
    id: 'export-user-data',
    endpoints: {
      exportUserData: createAuthEndpoint(
        EXPORT_USER_DATA_PATH,
        {
          method: 'POST',
          use: [sensitiveSessionMiddleware],
          body: z.object({ password: z.string().optional() }),
        },
        async (ctx) => {
          const { session } = ctx.context;
          if (session.session.impersonatedBy)
            throw new APIError('FORBIDDEN', {
              message: 'User data cannot be exported while impersonating',
              code: 'IMPERSONATED_SESSION_CANNOT_EXPORT_USER_DATA',
            });
          const account =
            await ctx.context.internalAdapter.findCredentialAccount(
              session.user.id,
            );

          if (account?.password) {
            const { password } = ctx.body;
            if (
              password &&
              password.length > ctx.context.password.config.maxPasswordLength
            )
              throw APIError.from(
                'BAD_REQUEST',
                BASE_ERROR_CODES.PASSWORD_TOO_LONG,
              );
            if (
              !password ||
              !(await ctx.context.password.verify({
                hash: account.password,
                password,
              }))
            )
              throw APIError.from(
                'BAD_REQUEST',
                BASE_ERROR_CODES.INVALID_PASSWORD,
              );
          } else if (
            ctx.context.sessionConfig.freshAge !== 0 &&
            Date.now() - new Date(session.session.createdAt).getTime() >=
              ctx.context.sessionConfig.freshAge * 1000
          )
            throw APIError.from(
              'BAD_REQUEST',
              BASE_ERROR_CODES.SESSION_EXPIRED,
            );

          return ctx.json(await userData(session.user.id));
        },
      ),
    },
    rateLimit: [
      {
        pathMatcher: (path) => path === EXPORT_USER_DATA_PATH,
        window: 60,
        max: 3,
      },
    ],
  }) satisfies BetterAuthPlugin;
