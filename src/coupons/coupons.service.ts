import { randomUUID } from 'crypto';

import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { anniversary } from '../attendance/leave-rules.js';
import { startDeletedRecordBatch } from '../deleted-records/request-batch.js';
import { AUDIT_LOG_RETENTION_MONTHS, auditLog } from '../db/schema/audit.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import {
  customerReward,
  customerRewardGrant,
} from '../db/schema/customer-rewards.js';
import { referralSetting } from '../db/schema/referrals.js';
import {
  coupon,
  couponIssueTriggerEnum,
  userCoupon,
  type Coupon,
  type CouponIssueTrigger,
  type UserCoupon,
} from '../db/schema/coupons.js';
import {
  DEFAULT_LANGUAGE,
  type ServingTemperatureLevel,
} from '../db/schema/enums.js';
import { menu } from '../db/schema/menus.js';
import {
  ORDER_TERMINAL_STATUSES,
  order,
  orderItem,
} from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { refund } from '../db/schema/refunds.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import {
  platformMonthStart,
  toPlatformTime,
} from '../common/constants/timezone.js';

import {
  applicableToOrganization,
  isCouponDeleted,
  notPointsRedeem,
  usableAtOpenStore,
  usableInCurrency,
  walletCouponUnexpired,
  withinCapacity,
  withinValidity,
} from '../common/utils/coupons.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import { localizedTextSql } from '../common/utils/localized-text.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import {
  allocateDiscount,
  sumOrderItems,
} from '../common/utils/order-items.js';
import {
  findOrganizationCurrencies,
  getOrganizationCurrency,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { isUniqueViolation } from '../common/utils/pg-errors.js';
import {
  isSectionHidden,
  loadHiddenSectionIds,
  loadListings,
  loadSectionParents,
} from '../menus/store-catalog-reads.js';

import { isConfirmedRefund } from '../orders/counted-orders.js';
import {
  isEnabledPartnerCoupon,
  recordPartnerCodeRefusal,
} from '../partners/partner-codes.js';
import { findPartnerCode } from '../partners/partner-orders.js';
import type { ResolvedOrderItem } from '../orders/order-pricing.service.js';
import { orderTotalsOf } from '../orders/order-totals.js';
import { staffDiscountOf } from '../orders/staff-discount.js';
import { deemedSaleOf, findStoreTaxId } from '../orders/staff-meals.js';
import { assignPrepaidTickets } from '../prepaid-plans/prepaid-redemptions.js';
import { heldPrepaidValue } from '../prepaid-plans/redeemed-value.js';
import {
  OrderPricingService,
  sectionAncestry,
} from '../orders/order-pricing.service.js';

import { assertTabletFor } from '../tablets/assert-tablet-for.js';
import { findTabletMemberGrant } from '../tablets/tablet-member-grant.js';
import type { PairedTablet } from '../tablets/tablets.service.js';
import { findVouchersViewedAt } from '../vouchers/vouchers-viewed-at.js';

import {
  walletCouponEndsAt,
  walletCouponReminder,
} from './coupon-reminders.js';
import {
  COUPON_DATE_FILTER_FIELDS,
  COUPON_ENUM_FILTER_FIELDS,
  COUPON_NUMBER_FILTER_FIELDS,
  COUPON_STRING_FILTER_FIELDS,
  type CouponPaginationQueryDto,
} from './dto/coupon-pagination-query.dto.js';
import {
  COUPON_RECIPIENT_DATE_FILTER_FIELDS,
  COUPON_RECIPIENT_ENUM_FILTER_FIELDS,
  COUPON_RECIPIENT_STRING_FILTER_FIELDS,
  type CouponRecipientQueryDto,
} from './dto/coupon-recipient-query.dto.js';
import type {
  AvailableCouponDto,
  ClaimableCouponDto,
  CouponListResponseDto,
  CouponRecipientStatus,
  CouponRecipientListResponseDto,
  CouponResponseDto,
  CustomerCouponDto,
  MyClaimableCouponDto,
  MyCouponResponseDto,
  UserCouponResponseDto,
} from './dto/coupon-response.dto.js';
import type {
  CreateCouponDto,
  UpdateCouponDto,
} from './dto/create-coupon.dto.js';
import type {
  SuggestNewCustomerOfferDto,
  SuggestNewCustomerOfferResponseDto,
} from './dto/suggest-new-customer-offer.dto.js';
import type {
  ValidateCouponDto,
  ValidateCouponResponseDto,
} from './dto/validate-coupon.dto.js';
import {
  badRequestError,
  conflictError,
  forbiddenError,
  notFoundError,
  rethrowCodeExists,
} from './coupon-errors.js';
import {
  countUnusedWalletCoupons,
  grantRefusal,
  isUsedUp,
} from './coupon-grants.js';
import {
  customerCouponMapper,
  findCouponTargetNames,
} from './customer-coupon.js';
import {
  findIdentityRefusal,
  findNewCustomerRefusal,
  lockNewCustomer,
  needsAutoCouponIdentity,
  needsNewCustomerIdentity,
  takeNewCustomerIdentity,
} from './new-customers.js';
import { findHeldCouponIds } from './held-coupons.js';
import { managedRefusal } from './reward-coupons.js';

const ORDER_AMOUNT = sql`(
  (SELECT COALESCE(SUM(${orderItem.unitPrice} * ${orderItem.orderQuantity}), 0) FROM ${orderItem} WHERE ${eq(orderItem.orderId, order.id)})
  - COALESCE(${order.discount}, 0)
  + ${order.prepaidValue}
)`;

const ORDER_NET_AMOUNT = sql`(
  ${ORDER_AMOUNT}
  - (SELECT COALESCE(SUM(${refund.amount}), 0) FROM ${refund} WHERE ${and(eq(refund.orderId, order.id), isConfirmedRefund)})
  - (${order.prepaidValue} - ${heldPrepaidValue()})
)`;

const AUDIT_CLOCK_SKEW_MS = 60_000;

const COUPON_SCOPE_COLUMNS = [
  'applicableOrganizationIds',
  'code',
  'discountType',
  'discountValue',
  'maxDiscountedQuantity',
  'menuItemIds',
  'menuSectionIds',
  'requiredMenuSectionIds',
  'scope',
] satisfies (keyof Coupon)[];

// 消費過才拿得到的券限首次消費的話，拿到時就不能用了
const isIssuedAfterPurchase = ({
  issueTrigger,
  pointsRedeem,
}: {
  issueTrigger: Coupon['issueTrigger'];
  pointsRedeem: boolean;
}) => pointsRedeem || issueTrigger === 'spend';

const isIssuedAtSignup = (
  { createdAt, validFrom }: Pick<Coupon, 'createdAt' | 'validFrom'>,
  signedUpAt: Date,
) => signedUpAt >= (validFrom ?? createdAt);

type CouponAmountTerms = {
  discountType: Coupon['discountType'];
  minSubtotal: number | string | null | undefined;
};

const hasNoCurrencyAmount = ({
  discountType,
  minSubtotal,
}: CouponAmountTerms) => discountType === 'percentage' && !Number(minSubtotal);

const assertNotUsedUp = async (
  db: Pick<DrizzleDB, 'select'>,
  couponId: string,
  limits: Pick<Coupon, 'totalLimit' | 'usedCount'>,
) => {
  if (
    limits.totalLimit !== null &&
    isUsedUp(limits, await countUnusedWalletCoupons(db, couponId))
  )
    throw badRequestError('usedUp');
};

const toUserCouponResponse = (
  voucher: UserCoupon,
  coupon: CustomerCouponDto,
): UserCouponResponseDto => ({
  id: voucher.id,
  coupon,
  source: voucher.source,
  usedAt: voucher.usedAt,
  expiresAt: voucher.expiresAt,
  createdAt: voucher.createdAt,
});

const isUsableInCurrency = (
  found: Pick<
    Coupon,
    'discountCurrency' | 'discountType' | 'issueTrigger' | 'minSubtotal'
  >,
  currency: string,
) =>
  found.discountCurrency === currency ||
  (found.issueTrigger !== 'partner' && hasNoCurrencyAmount(found));

const isEligibleFor =
  (
    found: Pick<
      Coupon,
      | 'freeDrink'
      | 'menuItemIds'
      | 'menuSectionIds'
      | 'requiredMenuSectionIds'
      | 'scope'
    >,
  ) =>
  (item: {
    catalogItemId: string;
    comboMenuSectionIds?: string[] | null;
    menuSectionIds: string[];
    servingTemperatureLevel?: ServingTemperatureLevel | null;
  }) =>
    found.scope === 'order' ||
    (found.freeDrink &&
      !!item.servingTemperatureLevel &&
      !item.comboMenuSectionIds) ||
    !!found.menuItemIds?.includes(item.catalogItemId) ||
    // 生日券免費的那份只折單點的，不把放在同分類的整份套餐折掉
    (!(item.comboMenuSectionIds && found.requiredMenuSectionIds?.length) &&
      item.menuSectionIds.some((id) => found.menuSectionIds?.includes(id)));

const discountedQuantities = (
  found: Pick<
    Coupon,
    | 'freeDrink'
    | 'maxDiscountedQuantity'
    | 'menuItemIds'
    | 'menuSectionIds'
    | 'requiredMenuSectionIds'
    | 'scope'
  >,
  items: {
    catalogItemId: string;
    comboMenuSectionIds?: string[] | null;
    menuSectionIds: string[];
    orderQuantity: number;
    servingTemperatureLevel?: ServingTemperatureLevel | null;
    unitPrice: string;
  }[],
): number[] => {
  const isEligible = isEligibleFor(found);
  const quantities = items.map((item) =>
    isEligible(item) ? item.orderQuantity : 0,
  );
  let remaining = found.maxDiscountedQuantity ?? Infinity;
  for (const index of [...items.keys()].sort(
    (a, b) => Number(items[b].unitPrice) - Number(items[a].unitPrice),
  )) {
    quantities[index] = Math.min(quantities[index], remaining);
    remaining -= quantities[index];
  }
  return quantities;
};

// 自備杯折掉的 5 元含在 unitPrice，不能折到負的
const discountableItems = (
  { freeDrink }: Pick<Coupon, 'freeDrink'>,
  items: ResolvedOrderItem[],
) =>
  freeDrink
    ? items.map((item) => ({
        ...item,
        unitPrice: Math.min(
          Number(item.basePrice),
          Number(item.unitPrice),
        ).toFixed(2),
      }))
    : items;

const lineTotalsOf = (items: { unitPrice: string }[], quantities: number[]) =>
  items.map((item, index) => Number(item.unitPrice) * quantities[index]);

type CouponTargets = {
  menuItemIds?: string[] | null;
  menuSectionIds?: string[] | null;
  requiredMenuSectionIds?: string[] | null;
};

const hasRequiredSection = (
  { requiredMenuSectionIds }: Pick<Coupon, 'requiredMenuSectionIds'>,
  items: {
    comboMenuSectionIds?: string[] | null;
    menuSectionIds: string[];
    orderQuantity: number;
  }[],
  discounted: number[],
) =>
  !requiredMenuSectionIds?.length ||
  items.some(
    (item, index) =>
      item.orderQuantity > discounted[index] &&
      [...item.menuSectionIds, ...(item.comboMenuSectionIds ?? [])].some((id) =>
        requiredMenuSectionIds.includes(id),
      ),
  );

const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

const couponDiscount = (
  found: Pick<Coupon, 'discountType' | 'discountValue'>,
  eligibleSubtotal: number,
): number =>
  found.discountType === 'percentage'
    ? Math.round((eligibleSubtotal * Number(found.discountValue)) / 100)
    : Math.min(
        Math.round(Number(found.discountValue)),
        Math.round(eligibleSubtotal),
      );

const COUPON_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  minSubtotal: 'last',
  totalLimit: 'highest',
  perUserLimit: 'highest',
  pointsCost: 'last',
  validFrom: 'lowest',
  validThrough: 'highest',
};

const COUPON_RECIPIENT_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  grantedByEmail: 'last',
  usedAt: 'last',
};

@Injectable()
export class CouponsService {
  private readonly logger = new Logger(CouponsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly orderPricingService: OrderPricingService,
  ) {}

  private async getOrgBySlug(slug: string) {
    const org = await this.db.query.organization.findFirst({
      where: eq(organization.slug, slug),
    });
    if (!org) throw organizationNotFoundError();
    return org;
  }

  private async normalizeApplicableOrganizationIds(
    ids: string[] | null | undefined,
    currentIds: string[] | null = null,
  ): Promise<string[] | null | undefined> {
    if (ids === undefined) return undefined;
    if (!ids?.length) return null;

    const unique = [...new Set(ids)];
    const found = await this.db
      .select({ id: organization.id, closedAt: organization.closedAt })
      .from(organization)
      .where(inArray(organization.id, unique));
    if (found.length !== unique.length)
      throw badRequestError('applicableOrganizationNotFound');
    if (found.some(({ id, closedAt }) => closedAt && !currentIds?.includes(id)))
      throw badRequestError('organizationClosed');
    return unique;
  }

  private async getApplicableOrganizations(
    coupons: Pick<Coupon, 'applicableOrganizationIds'>[],
  ): Promise<Map<string, { closed: boolean; name: string; slug: string }>> {
    const ids = [
      ...new Set(coupons.flatMap((c) => c.applicableOrganizationIds || [])),
    ];
    if (ids.length === 0) return new Map();

    const rows = await this.db
      .select({
        closedAt: organization.closedAt,
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      })
      .from(organization)
      .where(inArray(organization.id, ids))
      .orderBy(asc(organization.createdAt));
    return new Map(
      rows.map(({ closedAt, id, name, slug }) => [
        id,
        { closed: closedAt !== null, name, slug: slug || '' },
      ]),
    );
  }

  private orderApplicableOrgIds(
    ids: string[] | null | undefined,
    orgs: Map<string, { name: string; slug: string }>,
  ): string[] {
    return [...orgs.keys()].filter((id) => ids?.includes(id));
  }

  private assertDiscountValue(
    discountType: Coupon['discountType'],
    discountValue: number,
  ): void {
    if (discountType === 'percentage' && discountValue > 100)
      throw badRequestError('percentageTooHigh');
    if (discountType === 'fixed' && !Number.isInteger(discountValue))
      throw badRequestError('fixedValueNotInteger');
  }

  private assertIssueTrigger(
    issueTrigger: Coupon['issueTrigger'],
    issueMinSpend: number | null,
  ): void {
    if (issueTrigger === 'spend' && !issueMinSpend)
      throw badRequestError('issueMinSpendRequired');
  }

  private async assertScopeTargets(
    scope: Coupon['scope'],
    targets: CouponTargets,
    applicableOrganizationIds: string[] | null | undefined,
    saved?: CouponTargets,
  ): Promise<void> {
    if (scope !== 'item') return;

    if (!targets.menuItemIds?.length && !targets.menuSectionIds?.length)
      throw badRequestError('itemScopeTargetsRequired');

    const sectionIdsOf = (from?: CouponTargets) => [
      ...(from?.menuSectionIds ?? []),
      ...(from?.requiredMenuSectionIds ?? []),
    ];
    const itemIds = targets.menuItemIds ?? [];
    const sectionIds = sectionIdsOf(targets);
    const [items, sections] = await Promise.all([
      this.db
        .select({
          id: catalogItem.id,
          ownerId: catalogItem.ownerOrganizationId,
        })
        .from(catalogItem)
        .where(inArray(catalogItem.id, itemIds)),
      this.db
        .select({
          id: catalogSection.id,
          ownerId: catalogSection.ownerOrganizationId,
        })
        .from(catalogSection)
        .where(inArray(catalogSection.id, sectionIds)),
    ]);

    // 目錄刪掉的品項與分類仍留在券上，編輯其他欄位時不擋
    const hasUnknown = (
      ids: string[],
      rows: { id: string }[],
      savedIds: string[],
    ) =>
      ids.some(
        (id) => !savedIds.includes(id) && !rows.some((row) => row.id === id),
      );
    if (
      hasUnknown(itemIds, items, saved?.menuItemIds ?? []) ||
      hasUnknown(sectionIds, sections, sectionIdsOf(saved))
    )
      throw badRequestError('itemScopeTargetNotFound');

    const onlyOrganizationId =
      applicableOrganizationIds?.length === 1
        ? applicableOrganizationIds[0]
        : null;
    if (
      [...items, ...sections].some(
        ({ ownerId }) => ownerId !== null && ownerId !== onlyOrganizationId,
      )
    )
      throw badRequestError('itemScopeExclusiveTarget');
  }

  private assertValidityWindow(
    validFrom: Date | null | undefined,
    validThrough: Date | null | undefined,
  ): void {
    if (validFrom && validThrough && validFrom >= validThrough)
      throw badRequestError('scheduleInvalid');
  }

  private async resolveDiscountCurrency(
    applicableOrganizationIds: string[] | null | undefined,
    terms: CouponAmountTerms & { issueTrigger: Coupon['issueTrigger'] },
  ): Promise<string | undefined> {
    const currencies = await findOrganizationCurrencies(
      this.db,
      applicableOrganizationIds,
    );
    if (currencies.length > 1) {
      // 依消費金額發券時，門檻金額只累計同幣別門市的訂單
      if (hasNoCurrencyAmount(terms) && terms.issueTrigger !== 'spend')
        return undefined;
      throw badRequestError('currencyMixed');
    }

    return currencies[0];
  }

  async create(dto: CreateCouponDto): Promise<CouponResponseDto> {
    const managed = managedRefusal(dto.issueTrigger ?? null);
    if (managed) throw badRequestError(managed);

    const [created] = await this.db
      .insert(coupon)
      .values(await this.toCreateValues(dto))
      .returning()
      .catch(rethrowCodeExists);

    return created;
  }

  async toCreateValues(
    dto: CreateCouponDto,
  ): Promise<typeof coupon.$inferInsert> {
    const pointsRedeem = dto.pointsCost != null;
    const issueTrigger = pointsRedeem ? null : (dto.issueTrigger ?? null);
    const issueMinSpend = pointsRedeem ? null : (dto.issueMinSpend ?? null);

    this.assertDiscountValue(dto.discountType, dto.discountValue);
    this.assertIssueTrigger(issueTrigger, issueMinSpend);
    const applicableOrganizationIds =
      await this.normalizeApplicableOrganizationIds(
        dto.applicableOrganizationIds,
      );
    const scope = dto.scope ?? 'order';
    await this.assertScopeTargets(scope, dto, applicableOrganizationIds);
    const validFrom = dto.validFrom ? new Date(dto.validFrom) : undefined;
    const validThrough = dto.validThrough
      ? new Date(dto.validThrough)
      : undefined;
    this.assertValidityWindow(validFrom, validThrough);

    const code = dto.code.trim();
    const existing = await this.db.query.coupon.findFirst({
      where: sql`lower(${coupon.code}) = lower(${code})`,
    });
    if (existing) throw badRequestError('codeExists');

    return {
      id: randomUUID(),
      applicableOrganizationIds,
      code,
      discountCurrency: await this.resolveDiscountCurrency(
        applicableOrganizationIds,
        {
          discountType: dto.discountType,
          issueTrigger,
          minSubtotal: dto.minSubtotal,
        },
      ),
      discountType: dto.discountType,
      discountValue: dto.discountValue.toFixed(2),
      isActive: dto.isActive ?? true,
      isClaimable: pointsRedeem ? false : (dto.isClaimable ?? false),
      isPublic: pointsRedeem ? false : (dto.isPublic ?? false),
      issueMinSpend: issueMinSpend?.toFixed(2),
      issueTrigger,
      maxDiscountedQuantity:
        scope === 'item' ? dto.maxDiscountedQuantity : null,
      menuItemIds: scope === 'item' ? dto.menuItemIds : null,
      menuSectionIds: scope === 'item' ? dto.menuSectionIds : null,
      requiredMenuSectionIds:
        scope === 'item' ? dto.requiredMenuSectionIds : null,
      minSubtotal: dto.minSubtotal?.toFixed(2),
      newCustomerOnly: isIssuedAfterPurchase({ issueTrigger, pointsRedeem })
        ? false
        : (dto.newCustomerOnly ?? false),
      perUserLimit: dto.perUserLimit,
      pointsCost: dto.pointsCost,
      scope,
      totalLimit: dto.totalLimit,
      validFrom,
      validThrough,
    };
  }

  async findAll(
    query: CouponPaginationQueryDto = {},
    organizationId?: string,
  ): Promise<CouponListResponseDto> {
    const {
      lang = DEFAULT_LANGUAGE,
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    const couponFieldMap: Record<string, Column | SQL> = {
      code: coupon.code,
      scope: sql`${coupon.scope}::text`,
      discountType: sql`${coupon.discountType}::text`,
      discountValue: coupon.discountValue,
      minSubtotal: coupon.minSubtotal,
      totalLimit: coupon.totalLimit,
      usedCount: coupon.usedCount,
      perUserLimit: coupon.perUserLimit,
      pointsCost: coupon.pointsCost,
      validFrom: coupon.validFrom,
      validThrough: coupon.validThrough,
      isActive: sql`${coupon.isActive}::text`,
      createdAt: coupon.createdAt,
    };

    const applicableOrganizationNames = sql`COALESCE((SELECT string_agg(o.name, ', ' ORDER BY o.created_at, o.id) FROM organization o WHERE o.id = ANY(${coupon.applicableOrganizationIds})), '')`;
    const menuSectionNames = sql`(SELECT string_agg(${localizedTextSql(sql`cs.name`, lang)}, ', ' ORDER BY array_position(${coupon.menuSectionIds}, cs.id)) FROM catalog_section cs WHERE cs.id = ANY(${coupon.menuSectionIds}))`;
    const menuItemNames = sql`(SELECT string_agg(${localizedTextSql(sql`ci.name`, lang)}, ', ' ORDER BY array_position(${coupon.menuItemIds}, ci.id)) FROM catalog_item ci WHERE ci.id = ANY(${coupon.menuItemIds}))`;
    const orderBy: SQL[] =
      sortBy === 'distribution'
        ? [
            orderByDirection(coupon.isPublic, sortDirection),
            orderByDirection(coupon.isClaimable, sortDirection),
            orderByDirection(coupon.issueTrigger, sortDirection, 'last'),
            desc(coupon.createdAt),
          ]
        : sortBy === 'applicableOrganizationIds'
          ? [
              orderByDirection(applicableOrganizationNames, sortDirection),
              desc(coupon.createdAt),
            ]
          : sortBy === 'menuSectionIds'
            ? [
                orderByDirection(menuSectionNames, sortDirection, 'last'),
                desc(coupon.createdAt),
              ]
            : sortBy === 'menuItemIds'
              ? [
                  orderByDirection(menuItemNames, sortDirection, 'last'),
                  desc(coupon.createdAt),
                ]
              : sortBy
                ? [
                    orderByDirection(
                      couponFieldMap[sortBy],
                      sortDirection,
                      COUPON_SORT_NULLS[sortBy],
                    ),
                    desc(coupon.createdAt),
                  ]
                : [desc(coupon.createdAt)];

    const quickFilterCondition = buildQuickFilterCondition({
      customConditions: {
        applicableOrganizationIds: (value) =>
          this.buildApplicableOrganizationCondition('isAnyOf', value),
        distribution: (value) =>
          this.buildDistributionCondition('isAnyOf', value),
      },
      enumFields: COUPON_ENUM_FILTER_FIELDS,
      fieldMap: couponFieldMap,
      quickFilterEnums,
      quickFilterValue,
      textConditions: (value) => [
        ilike(coupon.code, `%${escapeLike(value)}%`),
        ilike(sql`${menuSectionNames}`, `%${escapeLike(value)}%`),
        ilike(sql`${menuItemNames}`, `%${escapeLike(value)}%`),
        ilike(sql`${coupon.discountValue}::text`, `%${escapeLike(value)}%`),
        ilike(sql`${coupon.minSubtotal}::text`, `%${escapeLike(value)}%`),
        ilike(sql`${coupon.totalLimit}::text`, `%${escapeLike(value)}%`),
        ilike(sql`${coupon.usedCount}::text`, `%${escapeLike(value)}%`),
        ilike(sql`${coupon.perUserLimit}::text`, `%${escapeLike(value)}%`),
        ilike(sql`${coupon.pointsCost}::text`, `%${escapeLike(value)}%`),
        ilike(localTimeText(coupon.validFrom), `%${escapeLike(value)}%`),
        ilike(localTimeText(coupon.validThrough), `%${escapeLike(value)}%`),
        ilike(localTimeText(coupon.createdAt), `%${escapeLike(value)}%`),
      ],
    });

    const where = and(
      filterField && filterOperator
        ? filterField === 'applicableOrganizationIds'
          ? this.buildApplicableOrganizationCondition(
              filterOperator,
              filterValue,
            )
          : filterField === 'distribution'
            ? this.buildDistributionCondition(filterOperator, filterValue)
            : buildFilterCondition(
                filterField,
                filterOperator,
                filterValue,
                couponFieldMap,
                COUPON_STRING_FILTER_FIELDS,
                COUPON_DATE_FILTER_FIELDS,
                COUPON_ENUM_FILTER_FIELDS,
                COUPON_NUMBER_FILTER_FIELDS,
              )
        : undefined,
      quickFilterCondition,
      organizationId ? applicableToOrganization(organizationId) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      this.db.query.coupon.findMany({
        where,
        orderBy: [...orderBy, desc(coupon.id)],
        limit,
        offset,
      }),
      this.db.select({ total: count() }).from(coupon).where(where),
    ]);

    const couponIds = rows.map(({ id }) => id);
    const [targetNames, claims, usedByOrders] = await Promise.all([
      findCouponTargetNames(this.db, rows, lang),
      couponIds.length
        ? this.db
            .select({
              couponId: userCoupon.couponId,
              reserved: count(
                sql`case when ${userCoupon.usedAt} is null and ${walletCouponUnexpired()} then 1 end`,
              ),
            })
            .from(userCoupon)
            .where(inArray(userCoupon.couponId, couponIds))
            .groupBy(userCoupon.couponId)
        : [],
      couponIds.length
        ? this.db
            .select({ id: coupon.id })
            .from(coupon)
            .where(
              and(
                inArray(coupon.id, couponIds),
                exists(
                  this.db
                    .select({ id: order.id })
                    .from(order)
                    .where(eq(order.couponId, coupon.id)),
                ),
              ),
            )
        : [],
    ]);
    const usedByOrderIds = new Set(usedByOrders.map(({ id }) => id));
    const reservedById = new Map(
      claims.map(({ couponId, reserved }) => [couponId, reserved]),
    );

    const data = rows.map((row) => ({
      ...row,
      claimed: reservedById.has(row.id) || usedByOrderIds.has(row.id),
      grantable:
        !grantRefusal(row, organizationId) &&
        !isUsedUp(row, reservedById.get(row.id) ?? 0),
      reservedCount: reservedById.get(row.id) ?? 0,
      menuItemNames:
        row.menuItemIds?.map((id) => targetNames.items.get(id) || id) ?? null,
      menuSectionNames:
        row.menuSectionIds?.map((id) => targetNames.sections.get(id) || id) ??
        null,
    }));

    return { data, total };
  }

  async findAllForOrganization(
    organizationSlug: string,
    query: CouponPaginationQueryDto = {},
  ): Promise<CouponListResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);

    const scopedQuery = {
      ...query,
      ...(query.filterField === 'applicableOrganizationIds' && {
        filterField: undefined,
        filterOperator: undefined,
        filterValue: undefined,
      }),
      ...(query.sortBy === 'applicableOrganizationIds' && {
        sortBy: undefined,
        sortDirection: undefined,
      }),
    };

    return this.findAll(scopedQuery, org.id);
  }

  async findOne(couponId: string): Promise<CouponResponseDto> {
    const found = await this.db.query.coupon.findFirst({
      where: eq(coupon.id, couponId),
    });
    if (!found) throw notFoundError('couponNotFound');

    return found;
  }

  private buildApplicableOrganizationCondition(
    operator: string,
    value: string | undefined,
  ): SQL | undefined {
    if (!value) return undefined;

    const arr = coupon.applicableOrganizationIds;
    const ids = value.split(',').filter(Boolean);
    if (ids.length === 0) return undefined;

    const hasAll = ids.includes('all');
    const orgIds = ids.filter((id) => id !== 'all');
    const idArray = sql`ARRAY[${sql.join(
      orgIds.map((id) => sql`${id}`),
      sql`, `,
    )}]::text[]`;

    switch (operator) {
      case 'is':
      case 'isAnyOf': {
        const conditions: SQL[] = [];
        if (hasAll) conditions.push(isNull(arr));
        if (orgIds.length) {
          const condition = or(isNull(arr), sql`${arr} && ${idArray}`);
          if (condition) conditions.push(condition);
        }
        return conditions.length ? or(...conditions) : undefined;
      }
      case 'not':
        return hasAll
          ? isNotNull(arr)
          : orgIds.length
            ? and(isNotNull(arr), sql`NOT (${arr} && ${idArray})`)
            : undefined;
    }
  }

  private buildDistributionCondition(
    operator: string,
    value: string | undefined,
  ): SQL | undefined {
    if (!value) return undefined;

    const isIssueTrigger = (v: string): v is CouponIssueTrigger =>
      couponIssueTriggerEnum.enumValues.some((trigger) => trigger === v);

    const match = (v: string): SQL | undefined =>
      v === 'isPublic'
        ? eq(coupon.isPublic, true)
        : v === 'isClaimable'
          ? eq(coupon.isClaimable, true)
          : isIssueTrigger(v)
            ? eq(coupon.issueTrigger, v)
            : undefined;

    switch (operator) {
      case 'is':
        return match(value);
      case 'not': {
        if (value === 'isPublic') return eq(coupon.isPublic, false);
        if (value === 'isClaimable') return eq(coupon.isClaimable, false);
        return isIssueTrigger(value)
          ? or(isNull(coupon.issueTrigger), ne(coupon.issueTrigger, value))
          : undefined;
      }
      case 'isAnyOf': {
        const conditions = value
          .split(',')
          .map(match)
          .filter((condition): condition is SQL => !!condition);
        return conditions.length ? or(...conditions) : undefined;
      }
    }
  }

  async findRecipients(
    couponId: string,
    query: CouponRecipientQueryDto = {},
  ): Promise<CouponRecipientListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    const granter = alias(user, 'granter');

    const recipientFieldMap: Record<string, Column | SQL> = {
      userEmail: user.email,
      grantedByEmail: granter.email,
      source: sql`${userCoupon.source}::text`,
      createdAt: userCoupon.createdAt,
      usedAt: userCoupon.usedAt,
    };

    const now = new Date();
    const status = sql<CouponRecipientStatus>`case
      when ${isNotNull(userCoupon.usedAt)} then 'used'
      when ${walletCouponUnexpired(now)} and ${or(isNull(coupon.validThrough), gte(coupon.validThrough, now))} then 'unused'
      else 'expired'
    end`;
    const filterFieldMap = { ...recipientFieldMap, usedAt: status };
    const enumFields = [...COUPON_RECIPIENT_ENUM_FILTER_FIELDS, 'usedAt'];

    const orderBy: SQL[] = sortBy
      ? [
          orderByDirection(
            recipientFieldMap[sortBy],
            sortDirection,
            COUPON_RECIPIENT_SORT_NULLS[sortBy],
          ),
          desc(userCoupon.createdAt),
        ]
      : [desc(userCoupon.createdAt)];

    const quickFilterCondition = buildQuickFilterCondition({
      enumFields,
      fieldMap: filterFieldMap,
      quickFilterEnums,
      quickFilterValue,
      textConditions: (value) => [
        ilike(user.email, `%${escapeLike(value)}%`),
        ilike(granter.email, `%${escapeLike(value)}%`),
        ilike(localTimeText(userCoupon.createdAt), `%${escapeLike(value)}%`),
        ilike(localTimeText(userCoupon.usedAt), `%${escapeLike(value)}%`),
      ],
    });

    const where = and(
      eq(userCoupon.couponId, couponId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            filterFieldMap,
            COUPON_RECIPIENT_STRING_FILTER_FIELDS,
            COUPON_RECIPIENT_DATE_FILTER_FIELDS,
            enumFields,
          )
        : undefined,
      quickFilterCondition,
    );

    const [data, [{ total }]] = await Promise.all([
      this.db
        .select({
          id: userCoupon.id,
          grantedByName: granter.name,
          grantedByEmail: granter.email,
          grantedByDeleted: sql<boolean>`${userCoupon.grantedBy} IS NOT NULL AND ${granter.id} IS NULL`,
          source: userCoupon.source,
          status,
          userEmail: user.email,
          usedAt: userCoupon.usedAt,
          expiresAt:
            sql<Date | null>`least(${userCoupon.expiresAt} - interval '1 millisecond', ${coupon.validThrough})`.mapWith(
              userCoupon.expiresAt,
            ),
          confirmationNumber: order.confirmationNumber,
          organizationSlug: organization.slug,
          createdAt: userCoupon.createdAt,
        })
        .from(userCoupon)
        .innerJoin(coupon, eq(coupon.id, userCoupon.couponId))
        .innerJoin(user, eq(user.id, userCoupon.userId))
        .leftJoin(granter, eq(granter.id, userCoupon.grantedBy))
        .leftJoin(order, eq(order.id, userCoupon.orderId))
        .leftJoin(organization, eq(organization.id, order.sellerId))
        .where(where)
        .orderBy(...orderBy, desc(userCoupon.id))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(userCoupon)
        .innerJoin(coupon, eq(coupon.id, userCoupon.couponId))
        .innerJoin(user, eq(user.id, userCoupon.userId))
        .leftJoin(granter, eq(granter.id, userCoupon.grantedBy))
        .where(where),
    ]);

    return { data, total };
  }

  async update(
    couponId: string,
    dto: UpdateCouponDto,
  ): Promise<CouponResponseDto> {
    const found = await this.db.query.coupon.findFirst({
      where: eq(coupon.id, couponId),
    });
    if (!found) throw notFoundError('couponNotFound');
    const managed =
      managedRefusal(found.issueTrigger) ??
      managedRefusal(dto.issueTrigger ?? null);
    if (managed) throw badRequestError(managed);

    const [updated] = await this.db
      .update(coupon)
      .set(await this.toUpdateValues(found, dto))
      .where(eq(coupon.id, couponId))
      .returning()
      .catch(rethrowCodeExists);

    return updated;
  }

  async toUpdateValues(
    found: Coupon,
    dto: UpdateCouponDto,
  ): Promise<Partial<typeof coupon.$inferInsert>> {
    const pointsRedeem =
      (dto.pointsCost === undefined ? found.pointsCost : dto.pointsCost) !=
      null;

    if (
      (dto.discountType ?? found.discountType) !== found.discountType ||
      (dto.discountValue ?? Number(found.discountValue)) !==
        Number(found.discountValue)
    )
      this.assertDiscountValue(
        dto.discountType ?? found.discountType,
        dto.discountValue ?? Number(found.discountValue),
      );
    const issueTrigger = pointsRedeem
      ? null
      : dto.issueTrigger === undefined
        ? found.issueTrigger
        : dto.issueTrigger;
    this.assertIssueTrigger(
      issueTrigger,
      pointsRedeem
        ? null
        : (dto.issueMinSpend ??
            (found.issueMinSpend ? Number(found.issueMinSpend) : null)),
    );
    const applicableOrganizationIds =
      await this.normalizeApplicableOrganizationIds(
        dto.applicableOrganizationIds,
        found.applicableOrganizationIds,
      );
    const effectiveOrganizationIds =
      applicableOrganizationIds === undefined
        ? found.applicableOrganizationIds
        : applicableOrganizationIds;
    const scope = dto.scope ?? found.scope;
    await this.assertScopeTargets(
      scope,
      {
        menuItemIds: dto.menuItemIds ?? found.menuItemIds,
        menuSectionIds: dto.menuSectionIds ?? found.menuSectionIds,
        requiredMenuSectionIds:
          dto.requiredMenuSectionIds === undefined
            ? found.requiredMenuSectionIds
            : dto.requiredMenuSectionIds,
      },
      effectiveOrganizationIds,
      found,
    );

    // null 表示清除期限，undefined 表示不變更
    const validFrom =
      dto.validFrom === null
        ? null
        : dto.validFrom
          ? new Date(dto.validFrom)
          : undefined;
    const validThrough =
      dto.validThrough === null
        ? null
        : dto.validThrough
          ? new Date(dto.validThrough)
          : undefined;
    if (validFrom !== undefined || validThrough !== undefined)
      this.assertValidityWindow(
        validFrom === undefined ? found.validFrom : validFrom,
        validThrough === undefined ? found.validThrough : validThrough,
      );

    if (dto.code !== undefined) {
      const duplicated = await this.db.query.coupon.findFirst({
        where: and(
          ne(coupon.id, found.id),
          sql`lower(${coupon.code}) = lower(${dto.code.trim()})`,
        ),
      });
      if (duplicated) throw badRequestError('codeExists');
    }

    return {
      applicableOrganizationIds,
      code: dto.code?.trim(),
      discountCurrency:
        applicableOrganizationIds === undefined &&
        dto.discountType === undefined &&
        dto.minSubtotal === undefined &&
        dto.issueTrigger === undefined &&
        dto.pointsCost === undefined
          ? undefined
          : await this.resolveDiscountCurrency(effectiveOrganizationIds, {
              discountType: dto.discountType ?? found.discountType,
              issueTrigger,
              minSubtotal:
                dto.minSubtotal === undefined
                  ? found.minSubtotal
                  : dto.minSubtotal,
            }),
      discountType: dto.discountType,
      discountValue: dto.discountValue?.toFixed(2),
      isActive: dto.isActive,
      isClaimable: pointsRedeem ? false : dto.isClaimable,
      isPublic: pointsRedeem ? false : dto.isPublic,
      issueMinSpend: pointsRedeem ? null : dto.issueMinSpend?.toFixed(2),
      issueTrigger: pointsRedeem ? null : dto.issueTrigger,
      maxDiscountedQuantity:
        scope === 'item' ? dto.maxDiscountedQuantity : null,
      menuItemIds: scope === 'item' ? dto.menuItemIds : null,
      menuSectionIds: scope === 'item' ? dto.menuSectionIds : null,
      requiredMenuSectionIds:
        scope === 'item' ? dto.requiredMenuSectionIds : null,
      minSubtotal:
        dto.minSubtotal === null ? null : dto.minSubtotal?.toFixed(2),
      newCustomerOnly: isIssuedAfterPurchase({ issueTrigger, pointsRedeem })
        ? false
        : dto.newCustomerOnly,
      perUserLimit: dto.perUserLimit,
      pointsCost: dto.pointsCost,
      scope: dto.scope,
      totalLimit: dto.totalLimit,
      updatedAt: new Date(),
      validFrom,
      validThrough,
    };
  }

  remove(couponId: string): Promise<void> {
    return this.removeMany([couponId]);
  }

  async removeMany(ids: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const id of ids.toSorted()) {
        await startDeletedRecordBatch(tx);
        const [locked] = await tx
          .select({ id: coupon.id })
          .from(coupon)
          .where(eq(coupon.id, id))
          .for('update');
        if (!locked) throw notFoundError('couponNotFound');

        const [claimed] = await tx
          .select({ id: userCoupon.id })
          .from(userCoupon)
          .where(eq(userCoupon.couponId, id))
          .limit(1);
        if (claimed) throw conflictError('inUse');

        const [reward] = await tx
          .select({ id: customerReward.id })
          .from(customerReward)
          .where(eq(customerReward.couponId, id))
          .limit(1);
        if (reward) throw conflictError('usedAsReward');

        const [referralPrize] = await tx
          .select({ id: referralSetting.id })
          .from(referralSetting)
          .where(
            or(
              eq(referralSetting.referredCouponId, id),
              eq(referralSetting.referrerCouponId, id),
            ),
          );
        if (referralPrize) throw conflictError('usedAsReward');

        const [rewardGrant] = await tx
          .select({ id: customerRewardGrant.id })
          .from(customerRewardGrant)
          .where(eq(customerRewardGrant.couponId, id))
          .limit(1);
        if (rewardGrant) throw conflictError('inUse');

        const [usedByOrder] = await tx
          .select({ id: order.id })
          .from(order)
          .where(eq(order.couponId, id))
          .limit(1);
        if (usedByOrder) throw conflictError('inUse');

        await tx.delete(coupon).where(eq(coupon.id, id));
      }
    });
  }

  private findAutoCoupons(where: SQL | undefined): Promise<Coupon[]> {
    return this.db.query.coupon.findMany({
      where: and(
        where,
        eq(coupon.isActive, true),
        isNotNull(coupon.issueTrigger),
        notPointsRedeem(),
        usableAtOpenStore(),
        withinValidity(),
      ),
    });
  }

  private async issueEligibleCoupons(
    organizationId: string,
    userId: string,
  ): Promise<void> {
    await this.issueAutoCoupons(
      userId,
      await this.findAutoCoupons(applicableToOrganization(organizationId)),
    );
  }

  async issueSignupCoupons(userId: string): Promise<void> {
    await this.issueAutoCoupons(
      userId,
      await this.findAutoCoupons(eq(coupon.issueTrigger, 'signup')),
    );
  }

  async issueEarnedSpendCoupons(userId: string): Promise<void> {
    const spendCoupons = await this.findAutoCoupons(
      and(eq(coupon.issueTrigger, 'spend'), withinCapacity()),
    );
    const earned = await Promise.all(
      spendCoupons.map((c) => this.unissuedSpendOrderIds(this.db, c, userId)),
    );

    await this.issueAutoCoupons(
      userId,
      spendCoupons.filter((_, index) => earned[index].length > 0),
    );
  }

  async issueBirthdayCoupons(now = new Date()): Promise<number> {
    const birthdayCoupons = await this.findAutoCoupons(
      and(eq(coupon.issueTrigger, 'birthday'), withinCapacity()),
    );
    if (birthdayCoupons.length === 0) return 0;

    const startOfYear = platformMonthStart(
      toPlatformTime(now).getUTCFullYear(),
      0,
    );
    const members = await this.db
      .select({ id: user.id })
      .from(user)
      .where(
        and(
          sql`extract(month from ${user.birthDate}) = ${toPlatformTime(now).getUTCMonth() + 1}`,
          or(
            ...birthdayCoupons.map((c) =>
              notExists(
                this.db
                  .select({ id: userCoupon.id })
                  .from(userCoupon)
                  .where(
                    and(
                      eq(userCoupon.couponId, c.id),
                      eq(userCoupon.userId, user.id),
                      eq(userCoupon.source, 'birthday'),
                      gte(userCoupon.createdAt, startOfYear),
                    ),
                  ),
              ),
            ),
          ),
        ),
      );

    for (const { id } of members) {
      try {
        await this.issueAutoCoupons(id, birthdayCoupons, now);
      } catch (error) {
        this.logger.error(`發放會員 ${id} 的生日券失敗`, error);
      }
    }

    return members.length;
  }

  private async issueAutoCoupons(
    userId: string,
    autoCoupons: Coupon[],
    now = new Date(),
  ): Promise<void> {
    if (autoCoupons.length === 0) return;

    // 生日券與消費券沒有唯一索引擋重複；用 no key update 才不會擋到參照會員的 insert 而與領券互鎖
    try {
      await this.db.transaction(async (tx) => {
        const checksIdentity = autoCoupons.some(
          (c) => needsNewCustomerIdentity(c) || c.issueTrigger === 'birthday',
        );
        if (checksIdentity) await lockNewCustomer(tx, userId);

        const [found] = await tx
          .select({ birthDate: user.birthDate, createdAt: user.createdAt })
          .from(user)
          .where(eq(user.id, userId))
          .for('no key update');
        if (!found) return;

        const remainingOf = async (c: Coupon, lock: boolean) => {
          const query = tx
            .select({
              totalLimit: coupon.totalLimit,
              usedCount: coupon.usedCount,
            })
            .from(coupon)
            .where(eq(coupon.id, c.id));
          const [row] = await (lock ? query.for('update') : query);
          if (!row) return 0;
          if (row.totalLimit === null) return Infinity;
          const reserved = await countUnusedWalletCoupons(tx, c.id);
          return Math.max(0, row.totalLimit - row.usedCount - reserved);
        };
        const remainingCapacity = async (c: Coupon) => {
          const unlocked = await remainingOf(c, false);
          return unlocked === 0 || unlocked === Infinity
            ? unlocked
            : remainingOf(c, true);
        };

        const lockedSpendOrderIds = await this.lockUnissuedSpendOrders(
          tx,
          autoCoupons.filter(({ issueTrigger }) => issueTrigger === 'spend'),
          userId,
        );

        const newCustomerRefusal = autoCoupons.some(
          (c) => c.newCustomerOnly || c.issueTrigger === 'birthday',
        )
          ? await findNewCustomerRefusal(tx, userId)
          : null;
        const identityRefusal = checksIdentity
          ? await findIdentityRefusal(tx, userId)
          : null;
        const needsIdentity = (c: Coupon) =>
          needsAutoCouponIdentity(c, newCustomerRefusal);
        const isIdentityTaken = async (c: Coupon) =>
          !needsIdentity(c) || !(await takeNewCustomerIdentity(tx, userId));

        for (const c of autoCoupons.toSorted((a, b) =>
          a.id < b.id ? -1 : 1,
        )) {
          if (c.newCustomerOnly && newCustomerRefusal) continue;
          if (needsIdentity(c) && identityRefusal) continue;

          if (c.issueTrigger === 'signup') {
            if (!isIssuedAtSignup(c, found.createdAt)) continue;

            const [issued] = await tx
              .select({ id: userCoupon.id })
              .from(userCoupon)
              .where(
                and(
                  eq(userCoupon.couponId, c.id),
                  eq(userCoupon.userId, userId),
                  eq(userCoupon.source, 'signup'),
                ),
              )
              .limit(1);
            if (
              issued ||
              (await remainingCapacity(c)) < 1 ||
              !(await isIdentityTaken(c))
            )
              continue;

            await tx
              .insert(userCoupon)
              .values({
                id: randomUUID(),
                couponId: c.id,
                source: 'signup',
                userId,
              })
              .onConflictDoNothing();
          }

          if (c.issueTrigger === 'birthday') {
            const taiwanNow = toPlatformTime(now);
            if (
              !found.birthDate ||
              found.birthDate.getUTCMonth() !== taiwanNow.getUTCMonth()
            )
              continue;

            const startOfYear = platformMonthStart(
              taiwanNow.getUTCFullYear(),
              0,
            );
            const [{ value: issuedThisYear }] = await tx
              .select({ value: count() })
              .from(userCoupon)
              .where(
                and(
                  eq(userCoupon.couponId, c.id),
                  eq(userCoupon.userId, userId),
                  eq(userCoupon.source, 'birthday'),
                  gte(userCoupon.createdAt, startOfYear),
                ),
              );
            if (
              issuedThisYear > 0 ||
              (await remainingCapacity(c)) < 1 ||
              !(await isIdentityTaken(c))
            )
              continue;

            await tx.insert(userCoupon).values({
              id: randomUUID(),
              couponId: c.id,
              expiresAt: platformMonthStart(
                taiwanNow.getUTCFullYear(),
                found.birthDate.getUTCMonth() + 1,
              ),
              source: 'birthday',
              userId,
            });
          }

          if (c.issueTrigger === 'spend') {
            const earned = lockedSpendOrderIds.length
              ? await this.unissuedSpendOrderIds(
                  tx,
                  c,
                  userId,
                  lockedSpendOrderIds,
                )
              : [];
            const issuable = earned.length
              ? Math.min(earned.length, await remainingCapacity(c))
              : 0;
            if (issuable > 0)
              await tx.insert(userCoupon).values(
                earned.slice(0, issuable).map((sourceOrderId) => ({
                  id: randomUUID(),
                  couponId: c.id,
                  source: 'spend' as const,
                  sourceOrderId,
                  userId,
                })),
              );
          }
        }
      });
    } catch (error) {
      if (!isCouponDeleted(error)) throw error;
    }
  }

  private async unissuedSpendOrderIds(
    tx: Pick<DrizzleDB, 'select'>,
    c: Coupon,
    userId: string,
    orderIds?: string[],
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: order.id })
      .from(order)
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        and(
          orderIds && inArray(order.id, orderIds),
          eq(organization.currency, c.discountCurrency),
          c.applicableOrganizationIds
            ? inArray(order.sellerId, c.applicableOrganizationIds)
            : undefined,
          eq(order.userId, userId),
          eq(order.isTrial, false),
          isNull(order.prepaidPlanId),
          gte(order.paymentDate, c.validFrom ?? c.createdAt),
          notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
          gte(ORDER_NET_AMOUNT, Number(c.issueMinSpend)),
          notExists(
            tx
              .select({ id: userCoupon.id })
              .from(userCoupon)
              .where(
                and(
                  eq(userCoupon.couponId, c.id),
                  eq(userCoupon.sourceOrderId, order.id),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(order.paymentDate), asc(order.id));

    return rows.map(({ id }) => id);
  }

  // 鎖住後才判定達標，同時進行的退款才不會漏收回；要先於券的鎖，退款是先鎖訂單再更新券
  private async lockUnissuedSpendOrders(
    tx: Pick<DrizzleDB, 'select'>,
    spendCoupons: Coupon[],
    userId: string,
  ): Promise<string[]> {
    const ids = new Set<string>();
    for (const c of spendCoupons)
      for (const id of await this.unissuedSpendOrderIds(tx, c, userId))
        ids.add(id);
    if (!ids.size) return [];

    const locked = await tx
      .select({ id: order.id })
      .from(order)
      .where(inArray(order.id, [...ids]))
      .orderBy(asc(order.id))
      .for('share');

    return locked.map(({ id }) => id);
  }

  async revokeUnearnedSpendCoupons(
    tx: Pick<DrizzleDB, 'delete' | 'select'>,
    orderId: string,
  ): Promise<void> {
    await tx
      .select({ id: order.id })
      .from(order)
      .where(eq(order.id, orderId))
      .for('share');

    await tx.delete(userCoupon).where(
      and(
        eq(userCoupon.sourceOrderId, orderId),
        isNull(userCoupon.usedAt),
        exists(
          tx
            .select({ id: order.id })
            .from(order)
            .innerJoin(coupon, eq(coupon.id, userCoupon.couponId))
            .where(
              and(
                eq(order.id, userCoupon.sourceOrderId),
                or(
                  isNull(order.paymentDate),
                  inArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
                  and(
                    gte(ORDER_AMOUNT, coupon.issueMinSpend),
                    lt(ORDER_NET_AMOUNT, coupon.issueMinSpend),
                  ),
                ),
              ),
            ),
        ),
      ),
    );
  }

  async getAvailable(
    organizationSlug: string,
    userId: string | null,
  ): Promise<AvailableCouponDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);
    if (userId) await this.issueEligibleCoupons(org.id, userId);

    const now = new Date();
    const wallet = userId
      ? await this.db
          .select({
            id: userCoupon.id,
            expiresAt: userCoupon.expiresAt,
            coupon,
          })
          .from(userCoupon)
          .innerJoin(coupon, eq(userCoupon.couponId, coupon.id))
          .where(
            and(
              eq(userCoupon.userId, userId),
              isNull(userCoupon.usedAt),
              applicableToOrganization(org.id),
              usableInCurrency(org.currency),
              eq(coupon.isActive, true),
              withinValidity(),
            ),
          )
          .orderBy(desc(userCoupon.createdAt))
      : [];
    const held = userId ? await findHeldCouponIds(this.db, userId, now) : null;
    const vouchers = wallet.filter(
      (v) => (!v.expiresAt || now < v.expiresAt) && !held?.has(v.id),
    );

    const walletCouponIds = wallet.map((v) => v.coupon.id);

    const publicCoupons = await this.db.query.coupon.findMany({
      where: and(
        applicableToOrganization(org.id),
        usableInCurrency(org.currency),
        eq(coupon.isActive, true),
        eq(coupon.isPublic, true),
        notPointsRedeem(),
        withinCapacity(),
        withinValidity(),
        userId
          ? or(
              isNull(coupon.perUserLimit),
              // RQB 會改寫 sql fragment 內的 Column，跨表欄位須寫死別名
              sql`(SELECT COUNT(*) FROM ${order} AS "o" WHERE "o"."user_id" = ${userId} AND ("o"."coupon_id" = ${coupon.id} OR ("o"."coupon_id" IS NULL AND lower("o"."discount_code") = lower(${coupon.code}) AND "o"."created_at" >= ${coupon.createdAt})) AND "o"."order_status" NOT IN (${sql.join(
                ORDER_TERMINAL_STATUSES.map((status) => sql`${status}`),
                sql`, `,
              )}) AND (${coupon.applicableOrganizationIds} IS NULL OR "o"."seller_id" = ANY(${coupon.applicableOrganizationIds}))) < ${coupon.perUserLimit}`,
            )
          : isNull(coupon.perUserLimit),
        ...(walletCouponIds.length
          ? [notInArray(coupon.id, walletCouponIds)]
          : []),
      ),
      orderBy: [desc(coupon.createdAt)],
    });
    const items = publicCoupons.some((c) => c.scope === 'item')
      ? await this.orderableItems(org.id)
      : [];

    const coupons = [...vouchers.map((v) => v.coupon), ...publicCoupons];
    const [toCustomerCoupon, { canObtain, canUse, needsVerification }] =
      await Promise.all([
        customerCouponMapper(this.db, coupons),
        this.newCustomerOffers(coupons, userId),
      ]);

    return [
      ...vouchers
        .filter((v) => canUse(v.coupon))
        .map((v) => ({
          ...toCustomerCoupon(v.coupon),
          userCouponId: v.id,
          expiresAt: v.expiresAt,
          verificationRequired: false,
        })),
      ...publicCoupons
        .filter(
          (c) =>
            canObtain(c) &&
            (c.scope === 'order' ||
              (items.some(isEligibleFor(c)) &&
                hasRequiredSection(
                  c,
                  items,
                  items.map((item) =>
                    c.maxDiscountedQuantity === null && isEligibleFor(c)(item)
                      ? item.orderQuantity
                      : 0,
                  ),
                ))),
        )
        .map((c) => ({
          ...toCustomerCoupon(c),
          userCouponId: null,
          expiresAt: null,
          verificationRequired: needsVerification(c),
        })),
    ];
  }

  private async newCustomerOffers(
    coupons: Pick<Coupon, 'newCustomerOnly'>[],
    userId: string | null,
  ) {
    const [refusal, identityRefusal] =
      userId && coupons.some((c) => c.newCustomerOnly)
        ? await Promise.all([
            findNewCustomerRefusal(this.db, userId),
            findIdentityRefusal(this.db, userId),
          ])
        : [null, null];
    const canUse = ({ newCustomerOnly }: Pick<Coupon, 'newCustomerOnly'>) =>
      !newCustomerOnly || (!!userId && !refusal);

    return {
      canObtain: (c: Pick<Coupon, 'newCustomerOnly'>) =>
        canUse(c) && !(c.newCustomerOnly && identityRefusal === 'identityUsed'),
      canUse,
      needsVerification: (c: Pick<Coupon, 'newCustomerOnly'>) =>
        c.newCustomerOnly && identityRefusal === 'verificationRequired',
    };
  }

  // 推薦的首單券只在綁定時發，不能直接輸入代碼跳過綁定
  private async isReferredCoupon(couponId: string) {
    const [found] = await this.db
      .select({ id: referralSetting.id })
      .from(referralSetting)
      .where(eq(referralSetting.referredCouponId, couponId));
    return !!found;
  }

  private async orderableItems(organizationId: string) {
    const orderMenu = await this.db.query.menu.findFirst({
      columns: { id: true },
      where: eq(menu.organizationId, organizationId),
    });
    if (!orderMenu) return [];

    const [listings, hiddenSectionIds, parentSectionIdOf] = await Promise.all([
      loadListings(this.db, orderMenu.id),
      loadHiddenSectionIds(this.db, orderMenu.id),
      loadSectionParents(this.db, organizationId),
    ]);
    const listedIds = listings.flatMap(({ catalogItemId, offers }) =>
      catalogItemId && offers[0]?.availability !== 'Discontinued'
        ? [catalogItemId]
        : [],
    );
    if (!listedIds.length) return [];

    const rows = await this.db
      .select({
        id: catalogItem.id,
        catalogSectionId: catalogItem.catalogSectionId,
      })
      .from(catalogItem)
      .where(
        and(
          inArray(catalogItem.id, listedIds),
          eq(catalogItem.discontinued, false),
        ),
      );
    return rows
      .filter(
        ({ catalogSectionId }) =>
          !isSectionHidden(
            parentSectionIdOf,
            hiddenSectionIds,
            catalogSectionId,
          ),
      )
      .map(({ id, catalogSectionId }) => ({
        catalogItemId: id,
        menuSectionIds: sectionAncestry(parentSectionIdOf, catalogSectionId),
        orderQuantity: 1,
      }));
  }

  async getClaimable(
    organizationSlug: string,
    userId: string | null,
  ): Promise<ClaimableCouponDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);

    const claimables = await this.db.query.coupon.findMany({
      where: and(
        applicableToOrganization(org.id),
        usableInCurrency(org.currency),
        eq(coupon.isActive, true),
        eq(coupon.isClaimable, true),
        notPointsRedeem(),
        withinValidity(),
        userId
          ? or(
              and(withinCapacity(), usableAtOpenStore()),
              // RQB 會改寫 sql fragment 內的 Column，跨表欄位須寫死別名
              sql`EXISTS (SELECT 1 FROM ${userCoupon} AS "uc" WHERE "uc"."coupon_id" = ${coupon.id} AND "uc"."user_id" = ${userId} AND "uc"."source" = 'claimed')`,
            )
          : and(withinCapacity(), usableAtOpenStore()),
      ),
      orderBy: [desc(coupon.createdAt)],
    });
    if (claimables.length === 0) return [];

    const claimed = userId
      ? await this.db.query.userCoupon.findMany({
          where: and(
            eq(userCoupon.userId, userId),
            eq(userCoupon.source, 'claimed'),
            inArray(
              userCoupon.couponId,
              claimables.map((c) => c.id),
            ),
          ),
        })
      : [];
    const claimedIds = new Set(claimed.map((v) => v.couponId));

    const [toCustomerCoupon, { canObtain, needsVerification }] =
      await Promise.all([
        customerCouponMapper(this.db, claimables),
        this.newCustomerOffers(claimables, userId),
      ]);

    return claimables
      .filter((c) => !userId || claimedIds.has(c.id) || canObtain(c))
      .map((c) => ({
        ...toCustomerCoupon(c),
        claimed: claimedIds.has(c.id),
        verificationRequired: !claimedIds.has(c.id) && needsVerification(c),
      }));
  }

  claim(couponId: string, userId: string): Promise<UserCouponResponseDto> {
    return this.claimWhere(
      () =>
        and(
          eq(coupon.id, couponId),
          eq(coupon.isClaimable, true),
          notPointsRedeem(),
        ),
      userId,
    );
  }

  claimPartnerCode(
    couponId: string,
    userId: string,
  ): Promise<UserCouponResponseDto> {
    return this.claimWhere(
      () => and(eq(coupon.id, couponId), isEnabledPartnerCoupon()),
      userId,
    );
  }

  private async claimWhere(
    where: () => SQL | undefined,
    userId: string,
  ): Promise<UserCouponResponseDto> {
    const claimable = () =>
      and(
        where(),
        eq(coupon.isActive, true),
        usableAtOpenStore(),
        withinValidity(),
      );
    const found = await this.db.query.coupon.findFirst({ where: claimable() });
    if (!found) throw badRequestError('notFound');

    const { created, locked } = await this.db
      .transaction(async (tx) => {
        await lockNewCustomer(tx, userId);
        const [locked] = await tx
          .select()
          .from(coupon)
          .where(claimable())
          .for('update');
        if (!locked) throw badRequestError('notFound');

        const refusal = locked.newCustomerOnly
          ? ((await findNewCustomerRefusal(tx, userId)) ??
            (await takeNewCustomerIdentity(tx, userId)))
          : null;
        if (refusal) throw badRequestError(refusal);

        if (
          locked.issueTrigger === 'partner' &&
          (await this.hasReachedPerUserLimit(tx, locked, userId))
        )
          throw badRequestError('perUserLimitReached');
        await assertNotUsedUp(tx, locked.id, locked);

        const [created] = await tx
          .insert(userCoupon)
          .values({
            id: randomUUID(),
            couponId: locked.id,
            source: 'claimed',
            userId,
          })
          .returning();
        return { created, locked };
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw badRequestError('alreadyClaimed');
        throw error;
      });

    const toCustomerCoupon = await customerCouponMapper(this.db, [locked]);

    return toUserCouponResponse(created, toCustomerCoupon(locked));
  }

  async grant(
    couponId: string,
    email: string,
    grantedBy: string,
    organizationId?: string,
  ): Promise<UserCouponResponseDto> {
    const found = await this.db.query.coupon.findFirst({
      where: eq(coupon.id, couponId),
    });
    if (!found) throw notFoundError('couponNotFound');

    const assertGrantable = (row: Coupon) => {
      const refusal = grantRefusal(row, organizationId);
      if (refusal === 'notGrantable') throw forbiddenError(refusal);
      if (refusal) throw badRequestError(refusal);
    };
    assertGrantable(found);

    const target = await this.db.query.user.findFirst({
      where: eq(user.email, email.trim().toLowerCase()),
    });
    if (!target) throw notFoundError('memberNotFound');

    const { created, locked } = await this.db.transaction(async (tx) => {
      await lockNewCustomer(tx, target.id);
      const [locked] = await tx
        .select()
        .from(coupon)
        .where(eq(coupon.id, found.id))
        .for('update');
      if (!locked) throw notFoundError('couponNotFound');
      assertGrantable(locked);
      const refusal = locked.newCustomerOnly
        ? ((await findNewCustomerRefusal(tx, target.id)) ??
          (await takeNewCustomerIdentity(tx, target.id)))
        : null;
      if (refusal)
        throw badRequestError(
          refusal === 'verificationRequired'
            ? 'grantVerificationRequired'
            : 'grantNotNewCustomer',
        );

      await assertNotUsedUp(tx, locked.id, locked);

      const [created] = await tx
        .insert(userCoupon)
        .values({
          id: randomUUID(),
          couponId: locked.id,
          grantedBy,
          source: 'granted',
          userId: target.id,
        })
        .returning();
      return { created, locked };
    });

    const toCustomerCoupon = await customerCouponMapper(this.db, [locked]);

    return toUserCouponResponse(created, toCustomerCoupon(locked));
  }

  async grantForOrganization(
    organizationSlug: string,
    couponId: string,
    email: string,
    grantedBy: string,
  ): Promise<UserCouponResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);

    return this.grant(couponId, email, grantedBy, org.id);
  }

  async getMine(
    organizationSlug: string,
    userId: string,
  ): Promise<UserCouponResponseDto[]> {
    const org = await this.getOrgBySlug(organizationSlug);
    await this.issueEligibleCoupons(org.id, userId);

    const vouchers = await this.db
      .select({ coupon, voucher: userCoupon })
      .from(userCoupon)
      .innerJoin(coupon, eq(userCoupon.couponId, coupon.id))
      .where(
        and(
          eq(userCoupon.userId, userId),
          eq(coupon.isActive, true),
          applicableToOrganization(org.id),
          usableInCurrency(org.currency),
        ),
      )
      .orderBy(desc(userCoupon.createdAt));

    const toCustomerCoupon = await customerCouponMapper(
      this.db,
      vouchers.map((v) => v.coupon),
    );

    return vouchers.map(({ coupon: c, voucher }) =>
      toUserCouponResponse(voucher, toCustomerCoupon(c)),
    );
  }

  async getAllMine(userId: string): Promise<MyCouponResponseDto[]> {
    await this.issueAutoCoupons(userId, await this.findAutoCoupons(undefined));

    const [viewedAt, wallet] = await Promise.all([
      findVouchersViewedAt(this.db, userId),
      this.db
        .select({ coupon, voucher: userCoupon })
        .from(userCoupon)
        .innerJoin(coupon, eq(userCoupon.couponId, coupon.id))
        .where(and(eq(userCoupon.userId, userId), eq(coupon.isActive, true)))
        .orderBy(desc(userCoupon.createdAt)),
    ]);
    const vouchers = wallet.toSorted((a, b) => {
      const [aEndsAt, bEndsAt] = [walletCouponEndsAt(a), walletCouponEndsAt(b)];

      return aEndsAt === bEndsAt ? 0 : aEndsAt - bEndsAt;
    });

    const coupons = vouchers.map((v) => v.coupon);
    const [orgs, toCustomerCoupon, newCustomerRefusal, held] =
      await Promise.all([
        this.getApplicableOrganizations(coupons),
        customerCouponMapper(this.db, coupons),
        coupons.some((c) => c.newCustomerOnly)
          ? findNewCustomerRefusal(this.db, userId)
          : null,
        findHeldCouponIds(this.db, userId),
      ]);

    return vouchers.map(({ coupon: c, voucher }) => {
      const orderedIds = this.orderApplicableOrgIds(
        c.applicableOrganizationIds,
        orgs,
      );
      const { isExpiringSoon, isNew } = walletCouponReminder(
        { coupon: c, voucher },
        viewedAt,
      );
      return {
        id: voucher.id,
        applicableOrganizationNames: c.applicableOrganizationIds
          ? orderedIds.map((id) => orgs.get(id)?.name || '')
          : null,
        applicableOrganizationSlugs: c.applicableOrganizationIds
          ? orderedIds.map((id) => orgs.get(id)?.slug || '')
          : null,
        applicableOrganizationsClosed:
          c.applicableOrganizationIds !== null &&
          orderedIds.every((id) => orgs.get(id)?.closed),
        coupon: toCustomerCoupon(c),
        heldByOrder: held.has(voucher.id),
        isExpiringSoon,
        isNew,
        newCustomerRefusal:
          c.newCustomerOnly && !voucher.usedAt ? newCustomerRefusal : null,
        source: voucher.source,
        usedAt: voucher.usedAt,
        expiresAt: voucher.expiresAt,
        createdAt: voucher.createdAt,
      };
    });
  }

  // 註冊禮和還沒消費過的會員的生日券在 LINE 驗證後自動發放，驗證前列出來讓會員知道
  private async findPendingAutoCoupons(userId: string): Promise<Coupon[]> {
    if ((await findIdentityRefusal(this.db, userId)) !== 'verificationRequired')
      return [];

    const taiwanNow = toPlatformTime(new Date());
    const [member, newCustomerRefusal, autoCoupons, issued] = await Promise.all(
      [
        this.db.query.user.findFirst({
          where: eq(user.id, userId),
          columns: { birthDate: true, createdAt: true },
        }),
        findNewCustomerRefusal(this.db, userId),
        this.findAutoCoupons(
          and(
            inArray(coupon.issueTrigger, ['signup', 'birthday']),
            withinCapacity(),
          ),
        ),
        this.db.query.userCoupon.findMany({
          where: and(
            eq(userCoupon.userId, userId),
            or(
              eq(userCoupon.source, 'signup'),
              and(
                eq(userCoupon.source, 'birthday'),
                gte(
                  userCoupon.createdAt,
                  platformMonthStart(taiwanNow.getUTCFullYear(), 0),
                ),
              ),
            ),
          ),
          columns: { couponId: true },
        }),
      ],
    );
    if (!member) return [];

    const issuedIds = new Set(issued.map(({ couponId }) => couponId));

    return autoCoupons.filter(
      (c) =>
        !issuedIds.has(c.id) &&
        needsAutoCouponIdentity(c, newCustomerRefusal) &&
        (c.issueTrigger === 'signup'
          ? isIssuedAtSignup(c, member.createdAt)
          : member.birthDate?.getUTCMonth() === taiwanNow.getUTCMonth()),
    );
  }

  async applicableOrganizationsMapper(coupons: Coupon[]) {
    const orgs = await this.getApplicableOrganizations(coupons);

    return ({ applicableOrganizationIds }: Coupon) => {
      const orderedIds = this.orderApplicableOrgIds(
        applicableOrganizationIds,
        orgs,
      );
      return {
        applicableOrganizationNames: applicableOrganizationIds
          ? orderedIds.map((id) => orgs.get(id)?.name || '')
          : null,
        applicableOrganizationSlugs: applicableOrganizationIds
          ? orderedIds.map((id) => orgs.get(id)?.slug || '')
          : null,
      };
    };
  }

  async getAllClaimable(userId: string): Promise<MyClaimableCouponDto[]> {
    const [pendingAutoCoupons, found] = await Promise.all([
      this.findPendingAutoCoupons(userId),
      this.db.query.coupon.findMany({
        where: and(
          eq(coupon.isActive, true),
          eq(coupon.isClaimable, true),
          notPointsRedeem(),
          usableAtOpenStore(),
          withinValidity(),
          withinCapacity(),
        ),
        orderBy: [desc(coupon.createdAt)],
      }),
    ]);
    const pendingIds = new Set(pendingAutoCoupons.map((c) => c.id));
    const claimables = [
      ...pendingAutoCoupons,
      ...found.filter((c) => !pendingIds.has(c.id)),
    ];
    if (claimables.length === 0) return [];

    const [
      claimed,
      toApplicableOrganizations,
      toCustomerCoupon,
      { canObtain, needsVerification },
    ] = await Promise.all([
      this.db.query.userCoupon.findMany({
        where: and(
          eq(userCoupon.userId, userId),
          eq(userCoupon.source, 'claimed'),
          inArray(
            userCoupon.couponId,
            claimables.map((c) => c.id),
          ),
        ),
      }),
      this.applicableOrganizationsMapper(claimables),
      customerCouponMapper(this.db, claimables),
      this.newCustomerOffers(claimables, userId),
    ]);
    const claimedIds = new Set(claimed.map((v) => v.couponId));

    return claimables
      .filter((c) => !claimedIds.has(c.id) && canObtain(c))
      .map((c) => ({
        ...toCustomerCoupon(c),
        ...toApplicableOrganizations(c),
        verificationRequired: pendingIds.has(c.id) || needsVerification(c),
      }));
  }

  async validate(
    organizationSlug: string,
    dto: ValidateCouponDto,
    sessionUserId: string | null,
    tablet: PairedTablet | null = null,
  ): Promise<ValidateCouponResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    const userId = await this.findMemberId(org.id, dto, sessionUserId, tablet);
    const items = await this.orderPricingService.resolveOrderItems(
      org.id,
      dto.items,
      dto.mode,
      null,
      userId,
    );

    const {
      coupon: found,
      discount,
      itemDiscounts,
    } = await this.getApplicableCoupon(org.id, dto.code, items, userId).catch(
      async (error: unknown) => {
        if (userId)
          await recordPartnerCodeRefusal(this.db, dto.code, userId, error);
        throw error;
      },
    );

    const { ownCupDiscount, subtotal, total } = orderTotalsOf(
      items,
      await assignPrepaidTickets(this.db, org.id, userId, items),
      { discount, itemDiscounts },
    );

    return {
      code: found.code,
      discount: discount.toFixed(2),
      ownCupDiscount: ownCupDiscount.toFixed(2),
      subtotal: subtotal.toFixed(2),
      total: total.toFixed(2),
    };
  }

  async suggestNewCustomerOffer(
    organizationSlug: string,
    dto: SuggestNewCustomerOfferDto,
    sessionUserId: string | null,
    tablet: PairedTablet | null = null,
    canSignMeals = false,
  ): Promise<SuggestNewCustomerOfferResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    const userId = await this.findMemberId(org.id, dto, sessionUserId, tablet);
    if (!userId) return { code: null };

    const offers = (await this.getAvailable(organizationSlug, userId)).filter(
      (c) => c.newCustomerOnly,
    );
    if (offers.length === 0) return { code: null };

    const items = await this.orderPricingService.resolveOrderItems(
      org.id,
      dto.items,
      dto.mode,
      null,
      userId,
    );

    // 套用優惠券就沒有員工折扣，折得比較少時不預設選；平板掃條碼的會員沒有員工折扣
    const staffDiscount = await staffDiscountOf(
      this.db,
      org.id,
      sessionUserId,
      items,
      {
        canSignMeals,
        pickupTime: dto.pickupTime ? new Date(dto.pickupTime) : null,
      },
    );
    let best: { code: string | null; discount: number } = {
      code: null,
      discount: staffDiscount
        ? staffDiscount.discount + deemedSaleOf(staffDiscount.items).amount
        : 0,
    };
    for (const { code } of offers) {
      const applied = await this.getApplicableCoupon(
        org.id,
        code,
        items,
        userId,
      ).catch((error: unknown) => {
        if (error instanceof BadRequestException) return null;
        throw error;
      });
      if (applied && applied.discount > best.discount)
        best = { code, discount: applied.discount };
    }

    return { code: best.code };
  }

  private async findMemberId(
    organizationId: string,
    dto: SuggestNewCustomerOfferDto,
    sessionUserId: string | null,
    tablet: PairedTablet | null,
  ): Promise<string | null> {
    if (tablet) assertTabletFor(tablet, organizationId, 'order');
    if (!dto.memberGrantId) return sessionUserId;

    const { userId } = await findTabletMemberGrant(
      this.db,
      tablet?.id,
      dto.memberGrantId,
      dto,
    );
    return userId;
  }

  async getApplicableCoupon(
    organizationId: string,
    code: string,
    items: ResolvedOrderItem[],
    userId: string | null,
  ): Promise<{
    coupon: Coupon;
    discount: number;
    itemDiscounts: number[];
    // 有值代表這是招待券，視為銷售的發票以這個統編為買受人
    treatBuyerTaxId: string | null;
    userCouponId: string | null;
  }> {
    const [{ found, matches }, currency] = await Promise.all([
      this.findCouponByCode(organizationId, code),
      getOrganizationCurrency(this.db, organizationId),
    ]);
    if (!found && matches.some((c) => c.isActive))
      throw badRequestError('notApplicableHere');
    if (!found || !found.isActive) throw badRequestError('notFound');
    if (!isUsableInCurrency(found, currency))
      throw badRequestError('notApplicableHere');

    const now = new Date();
    if (found.validFrom && now < found.validFrom)
      throw badRequestError('notYetValid');
    if (found.validThrough && now > found.validThrough)
      throw badRequestError('expired');

    const unusedVoucher = (where?: SQL) =>
      userId
        ? this.db.query.userCoupon.findFirst({
            where: and(
              eq(userCoupon.couponId, found.id),
              eq(userCoupon.userId, userId),
              isNull(userCoupon.usedAt),
              where,
            ),
            orderBy: [asc(userCoupon.expiresAt), asc(userCoupon.createdAt)],
          })
        : undefined;
    const held = userId ? await findHeldCouponIds(this.db, userId, now) : null;
    const voucher = await unusedVoucher(
      and(
        walletCouponUnexpired(now),
        held?.size ? notInArray(userCoupon.id, [...held]) : undefined,
      ),
    );
    if (!voucher && (await unusedVoucher(walletCouponUnexpired(now))))
      throw badRequestError('heldByOrder');
    if (!voucher && (await unusedVoucher())) throw badRequestError('expired');

    if (!voucher && found.pointsCost !== null)
      throw badRequestError('pointsOnly');
    if (
      !voucher &&
      found.issueTrigger !== 'partner' &&
      (found.issueTrigger !== null || found.isClaimable) &&
      !found.isPublic
    )
      throw badRequestError('walletOnly');
    const partnerCode =
      found.issueTrigger === 'partner'
        ? await findPartnerCode(this.db, found.id)
        : null;
    if (
      !voucher &&
      found.issueTrigger === 'partner' &&
      (!partnerCode || partnerCode.isDisabled)
    )
      throw badRequestError('notFound');
    const treatBuyerTaxId = partnerCode?.isTreat
      ? await findStoreTaxId(this.db, organizationId)
      : null;
    // 沒有統編就開不出視為銷售的發票，不能招待
    if (partnerCode?.isTreat && !treatBuyerTaxId)
      throw badRequestError('notApplicableHere');

    if (found.newCustomerOnly) {
      if (!voucher && (await this.isReferredCoupon(found.id)))
        throw badRequestError('walletOnly');
      if (!userId) throw badRequestError('memberOnly');

      const refusal =
        (await findNewCustomerRefusal(this.db, userId)) ??
        (voucher ? null : await findIdentityRefusal(this.db, userId));
      if (refusal) throw badRequestError(refusal);
    }

    if (!voucher) await assertNotUsedUp(this.db, found.id, found);

    if (
      (!voucher || found.issueTrigger === 'partner') &&
      found.perUserLimit !== null
    ) {
      if (!userId) throw badRequestError('memberOnly');

      if (await this.hasReachedPerUserLimit(this.db, found, userId))
        throw badRequestError('perUserLimitReached');
    }

    // 用預購券的份不能再套優惠券
    const eligible = items.filter(({ prepaidUnitPrice }) => !prepaidUnitPrice);
    const subtotal = sumOrderItems(eligible);
    if (found.minSubtotal && subtotal < Number(found.minSubtotal))
      throw badRequestError('minSubtotal', {
        amount: Math.round(Number(found.minSubtotal)),
      });

    const discountable = discountableItems(found, eligible);
    const quantities = discountedQuantities(found, discountable);
    if (!hasRequiredSection(found, eligible, quantities))
      throw badRequestError('requiredSectionMissing');

    const lineTotals = lineTotalsOf(discountable, quantities);
    const discount = couponDiscount(found, sum(lineTotals));
    if (discount <= 0) throw badRequestError('notApplicable');

    const allocated = allocateDiscount(discount, lineTotals);

    return {
      coupon: found,
      discount,
      itemDiscounts: items.map((item) =>
        item.prepaidUnitPrice ? 0 : allocated[eligible.indexOf(item)],
      ),
      treatBuyerTaxId,
      userCouponId: voucher?.id || null,
    };
  }

  async inferItemDiscounts(placed: {
    createdAt: Date;
    discount: string | null;
    discountCode: string | null;
    items: {
      catalogItemId: string | null;
      discount: string | null;
      orderQuantity: number;
      unitPrice: string;
    }[];
    sellerId: string;
  }): Promise<number[] | null> {
    if (
      !placed.discountCode ||
      !(Number(placed.discount) > 0) ||
      placed.items.some((item) => item.discount !== null) ||
      placed.createdAt <= anniversary(new Date(), -AUDIT_LOG_RETENTION_MONTHS)
    )
      return null;

    const { found } = await this.findCouponByCode(
      placed.sellerId,
      placed.discountCode,
    );
    if (!found || found.createdAt > placed.createdAt) return null;

    // 改讀目錄前的舊訂單沒有目錄品項 id，不推算
    const placedItems = placed.items.flatMap(({ catalogItemId, ...item }) =>
      catalogItemId ? [{ ...item, catalogItemId }] : [],
    );
    if (found.scope === 'item' && placedItems.length !== placed.items.length)
      return null;

    const usesSections =
      found.scope === 'item' &&
      (!!found.menuSectionIds?.length ||
        !!found.requiredMenuSectionIds?.length);
    const sectionsOf = new Map<string, string[]>();
    if (usesSections) {
      const catalogItemIds = placedItems.map((item) => item.catalogItemId);
      const [catalogItems, parentSectionIdOf] = await Promise.all([
        this.db
          .select({
            id: catalogItem.id,
            sectionId: catalogItem.catalogSectionId,
          })
          .from(catalogItem)
          .where(inArray(catalogItem.id, catalogItemIds)),
        loadSectionParents(this.db, placed.sellerId),
      ]);
      for (const item of catalogItems)
        sectionsOf.set(
          item.id,
          sectionAncestry(parentSectionIdOf, item.sectionId),
        );
      if (catalogItemIds.some((id) => !sectionsOf.has(id))) return null;
    }

    const auditRow = (condition: SQL | undefined) =>
      sql<boolean>`exists (select 1 from ${auditLog} where ${condition})`;
    const auditedResources = usesSections
      ? (['coupon', 'catalogItem', 'catalogSection'] as const)
      : (['coupon'] as const);
    const changedSince = gte(
      auditLog.createdAt,
      new Date(placed.createdAt.getTime() - AUDIT_CLOCK_SKEW_MS),
    );
    const {
      rows: [audit],
    } = await this.db.execute<{ changed: boolean; covered: boolean }>(sql`
      select
        ${and(
          ...auditedResources.map((resource) =>
            auditRow(
              and(
                eq(auditLog.resource, resource),
                lte(auditLog.createdAt, placed.createdAt),
              ),
            ),
          ),
        )} as covered,
        ${or(
          auditRow(
            and(
              eq(auditLog.resource, 'coupon'),
              eq(auditLog.resourceId, found.id),
              changedSince,
              sql`${auditLog.changes} ?| array[${sql.join(
                COUPON_SCOPE_COLUMNS.map((column) => sql`${column}`),
                sql`, `,
              )}]::text[]`,
            ),
          ),
          ...(usesSections
            ? [
                auditRow(
                  and(
                    eq(auditLog.resource, 'catalogItem'),
                    inArray(auditLog.resourceId, [...sectionsOf.keys()]),
                    changedSince,
                    sql`${auditLog.changes} ? ${'catalogSectionId'}`,
                  ),
                ),
                auditRow(
                  and(
                    eq(auditLog.resource, 'catalogSection'),
                    inArray(auditLog.resourceId, [
                      ...new Set([...sectionsOf.values()].flat()),
                    ]),
                    changedSince,
                    sql`${auditLog.changes} ? ${'parentCatalogSectionId'}`,
                  ),
                ),
              ]
            : []),
        )} as changed
    `);
    if (!audit.covered || audit.changed) return null;

    const items = placed.items.map((item) => ({
      ...item,
      catalogItemId: item.catalogItemId ?? '',
      menuSectionIds: sectionsOf.get(item.catalogItemId ?? '') ?? [],
    }));
    const quantities = discountedQuantities(found, items);
    if (!hasRequiredSection(found, items, quantities)) return null;

    const lineTotals = lineTotalsOf(items, quantities);
    const discount = couponDiscount(found, sum(lineTotals));
    if (discount !== Number(placed.discount)) return null;

    return allocateDiscount(discount, lineTotals);
  }

  private async findCouponByCode(organizationId: string, code: string) {
    const matches = await this.db.query.coupon.findMany({
      where: sql`lower(${coupon.code}) = lower(${code.trim()})`,
    });
    const found = matches.find(
      (c) =>
        !c.applicableOrganizationIds ||
        c.applicableOrganizationIds.includes(organizationId),
    );

    return { found, matches };
  }

  async hasReachedPerUserLimit(
    db: Pick<DrizzleDB, 'select'>,
    found: Coupon,
    userId: string,
  ): Promise<boolean> {
    return (
      found.perUserLimit !== null &&
      (await this.countUserCouponOrders(db, found, userId)) >=
        found.perUserLimit
    );
  }

  private async countUserCouponOrders(
    db: Pick<DrizzleDB, 'select'>,
    found: Coupon,
    userId: string,
  ): Promise<number> {
    const [{ value }] = await db
      .select({ value: count() })
      .from(order)
      .where(
        and(
          ...(found.applicableOrganizationIds
            ? [inArray(order.sellerId, found.applicableOrganizationIds)]
            : []),
          eq(order.userId, userId),
          or(
            eq(order.couponId, found.id),
            and(
              isNull(order.couponId),
              sql`lower(${order.discountCode}) = lower(${found.code})`,
              gte(order.createdAt, found.createdAt),
            ),
          ),
          notInArray(order.orderStatus, [...ORDER_TERMINAL_STATUSES]),
        ),
      );
    return value;
  }

  async redeem(
    db: Pick<DrizzleDB, 'execute' | 'insert' | 'select' | 'update'>,
    applied: {
      coupon: Coupon;
      orderId: string;
      userCouponId: string | null;
      userId: string | null;
    },
  ): Promise<void> {
    const { issueTrigger, newCustomerOnly, perUserLimit } = applied.coupon;
    if (newCustomerOnly && applied.userId) {
      // 新客優惠跨券、跨門市只能用一次，不同門市同時下單也要排隊
      await lockNewCustomer(db, applied.userId);
      const refusal =
        (await findNewCustomerRefusal(db, applied.userId, applied.orderId)) ??
        (applied.userCouponId
          ? null
          : await takeNewCustomerIdentity(db, applied.userId));
      if (refusal) throw badRequestError(refusal);
    }

    if (
      (!applied.userCouponId || issueTrigger === 'partner') &&
      perUserLimit !== null &&
      applied.userId
    ) {
      await db.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${applied.coupon.id}:${applied.userId}`}, 0))`,
      );
      const used = await this.countUserCouponOrders(
        db,
        applied.coupon,
        applied.userId,
      );
      if (used > perUserLimit) throw badRequestError('perUserLimitReached');
    }

    if (!applied.userCouponId) {
      const [locked] = await db
        .select({ totalLimit: coupon.totalLimit, usedCount: coupon.usedCount })
        .from(coupon)
        .where(eq(coupon.id, applied.coupon.id))
        .for('update');
      if (locked) await assertNotUsedUp(db, applied.coupon.id, locked);
    }

    const updated = await db
      .update(coupon)
      .set({ updatedAt: new Date(), usedCount: sql`${coupon.usedCount} + 1` })
      .where(
        and(
          eq(coupon.id, applied.coupon.id),
          ...(applied.userCouponId
            ? []
            : [
                or(
                  isNull(coupon.totalLimit),
                  lt(coupon.usedCount, coupon.totalLimit),
                ),
              ]),
        ),
      )
      .returning({ id: coupon.id });
    if (updated.length === 0) throw badRequestError('usedUp');

    if (applied.userCouponId) {
      const consumed = await db
        .update(userCoupon)
        .set({
          orderId: applied.orderId,
          updatedAt: new Date(),
          usedAt: new Date(),
        })
        .where(
          and(
            eq(userCoupon.id, applied.userCouponId),
            isNull(userCoupon.usedAt),
            walletCouponUnexpired(),
          ),
        )
        .returning({ id: userCoupon.id });
      if (consumed.length === 0) throw badRequestError('usedUp');
    }
  }

  async restore(
    db: Pick<DrizzleDB, 'delete' | 'select' | 'update'>,
    applied: { code: string; orderId: string },
  ): Promise<void> {
    const [held] = await db
      .update(userCoupon)
      .set({ orderId: null, updatedAt: new Date(), usedAt: null })
      .where(eq(userCoupon.orderId, applied.orderId))
      .returning({
        couponId: userCoupon.couponId,
        id: userCoupon.id,
        revokedAt: userCoupon.revokedAt,
        sourceOrderId: userCoupon.sourceOrderId,
      });
    if (held?.revokedAt)
      await db.delete(userCoupon).where(eq(userCoupon.id, held.id));
    if (held?.sourceOrderId)
      await this.revokeUnearnedSpendCoupons(db, held.sourceOrderId);

    const [found] = await db
      .select({ id: coupon.id })
      .from(order)
      .innerJoin(
        coupon,
        or(
          eq(coupon.id, order.couponId),
          and(
            isNull(order.couponId),
            held
              ? eq(coupon.id, held.couponId)
              : and(
                  sql`lower(${coupon.code}) = lower(${applied.code})`,
                  lte(coupon.createdAt, order.createdAt),
                ),
          ),
        ),
      )
      .where(eq(order.id, applied.orderId));

    if (found)
      await db
        .update(coupon)
        .set({
          updatedAt: new Date(),
          usedCount: sql`GREATEST(${coupon.usedCount} - 1, 0)`,
        })
        .where(eq(coupon.id, found.id));
  }
}
