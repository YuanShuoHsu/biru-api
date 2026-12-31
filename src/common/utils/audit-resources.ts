import {
  and,
  asc,
  eq,
  getTableColumns,
  getTableName,
  inArray,
  sql,
} from 'drizzle-orm';
import type { AnyPgTable, PgColumn } from 'drizzle-orm/pg-core';

import type {
  AuditChangeLabels,
  AuditChanges,
  AuditedResource,
  AuditResourceLabel,
} from '../../db/schema/audit.js';
import { banner } from '../../db/schema/banners.js';
import { announcement } from '../../db/schema/bulletin.js';
import { cashDevice, cashDeviceEvent } from '../../db/schema/cash-devices.js';
import {
  catalogItem,
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemComboGroup,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogMedia,
  catalogModifier,
  catalogModifierGroup,
  catalogModifierRule,
  catalogSection,
} from '../../db/schema/catalog.js';
import {
  checklistStoreSetting,
  checklistTemplate,
  checklistTemplateItem,
} from '../../db/schema/checklists.js';
import { coupon, userCoupon } from '../../db/schema/coupons.js';
import {
  customerReward,
  customerRewardSetting,
} from '../../db/schema/customer-rewards.js';
import { deletedRecord } from '../../db/schema/deleted-records.js';
import { deliveryPlatformStore } from '../../db/schema/delivery-platforms.js';
import {
  diningTable,
  diningTableCombination,
} from '../../db/schema/dining-tables.js';
import {
  organizationInvoiceSetting,
  organizationPaymentMerchant,
} from '../../db/schema/ecpay-merchants.js';
import {
  equipment,
  equipmentMaintenanceLog,
  equipmentMaintenanceTask,
  equipmentMaintenanceTaskMenuItem,
} from '../../db/schema/equipment.js';
import {
  ingredient,
  ingredientIncident,
  purchaseOrder,
  purchaseOrderItem,
  recipe,
  recipeIngredient,
  supplier,
  supplierBill,
  takeawayPackaging,
} from '../../db/schema/inventory.js';
import { invoice } from '../../db/schema/invoices.js';
import { kitchenStation } from '../../db/schema/kitchen-stations.js';
import { manualPrintJob } from '../../db/schema/manual-prints.js';
import {
  diningRules,
  menu,
  menuItem,
  menuSection,
  modifier,
  offer,
} from '../../db/schema/menus.js';
import { operatingCost } from '../../db/schema/operating-costs.js';
import { orderReview } from '../../db/schema/order-reviews.js';
import { order, orderItem } from '../../db/schema/orders.js';
import {
  invitation,
  member,
  organization,
  organizationOperatingType,
  organizationQrSecret,
  organizationSpecialHours,
  organizationWifi,
  team,
} from '../../db/schema/organizations.js';
import { orderLabelSetting } from '../../db/schema/order-labels.js';
import {
  partner,
  partnerCode,
  partnerCommissionPlan,
  partnerSettlement,
} from '../../db/schema/partners.js';
import { pointSetting, pointTransaction } from '../../db/schema/points.js';
import { prepaidPlan, prepaidSetting } from '../../db/schema/prepaid-plans.js';
import { emailCampaign } from '../../db/schema/email-campaigns.js';
import { promotion } from '../../db/schema/promotions.js';
import { printer } from '../../db/schema/printers.js';
import { referralSetting } from '../../db/schema/referrals.js';
import { refund } from '../../db/schema/refunds.js';
import { reservation, reservationTable } from '../../db/schema/reservations.js';
import { storeLayout } from '../../db/schema/store-layout.js';
import { storePhoto } from '../../db/schema/store-photos.js';
import { tabletDevice } from '../../db/schema/tablets.js';
import { user } from '../../db/schema/users.js';
import { waitlistTicket } from '../../db/schema/waitlist.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { formatTicketNumber } from '../../waitlist/waitlist-rules.js';

import type { AuditSubTable } from '../decorators/audit.decorator.js';

type Row = Record<string, unknown>;

type AuditableTable = AnyPgTable & { id: PgColumn };

export type AuditLabelScope = AuditedResource | AuditSubTable;

type AuditLabel = {
  resourceLabel: AuditResourceLabel | null;
  ancestorIds: string[];
};

export const AUDIT_TABLES: Record<AuditedResource, AuditableTable> = {
  menu,
  menuSection,
  menuItem,
  modifier,
  order,
  userCoupon,
  coupon,
  banner,
  invoice,
  supplier,
  ingredient,
  recipe,
  organization,
  waitlistTicket,
  member,
  invitation,
  user,
  team,
  pointTransaction,
  pointSetting,
  storePhoto,
  catalogSection,
  catalogItem,
  catalogModifierGroup,
  catalogModifier,
  catalogItemModifierGroup,
  catalogItemAddOn,
  checklistTemplate,
  cashDevice,
  operatingCost,
  orderReview,
  equipment,
  equipmentMaintenanceTask,
  equipmentMaintenanceLog,
  purchaseOrder,
  kitchenStation,
  tablet: tabletDevice,
  catalogItemComboGroup,
  prepaidPlan,
  prepaidSetting,
  promotion,
  emailCampaign,
  reservation,
  customerRewardSetting,
  referralSetting,
  partner,
  partnerCommissionPlan,
  announcement,
  supplierBill,
  ingredientIncident,
  diningRules,
};

export const AUDIT_SUB_TABLES: Record<AuditSubTable, AnyPgTable> = {
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogMedia,
  catalogModifierRule,
  cashDeviceEvent,
  checklistStoreSetting,
  checklistTemplateItem,
  customerReward,
  deliveryPlatformStore,
  diningTable,
  diningTableCombination,
  equipmentMaintenanceTaskMenuItem,
  invoiceSetting: organizationInvoiceSetting,
  manualPrintJob,
  offer,
  operatingType: organizationOperatingType,
  orderItem,
  orderLabelSetting,
  orderQrSecret: organizationQrSecret,
  organizationWifi,
  partnerCode,
  partnerSettlement,
  paymentMerchant: organizationPaymentMerchant,
  printer,
  purchaseOrderItem,
  recipeIngredient,
  refund,
  reservationTable,
  specialHours: organizationSpecialHours,
  storeLayout,
  takeawayPackaging,
};

export const AUDIT_KEY_COLUMNS: Partial<Record<AuditLabelScope, string>> = {
  deliveryPlatformStore: 'platform',
  invoiceSetting: 'organizationId',
  operatingType: 'organizationId',
  orderLabelSetting: 'organizationId',
  orderQrSecret: 'organizationId',
  organizationWifi: 'organizationId',
  partnerCode: 'couponId',
  paymentMerchant: 'organizationId',
  storeLayout: 'organizationId',
};

export const AUDIT_IGNORED_COLUMNS: Partial<Record<AuditLabelScope, string[]>> =
  {
    announcement: ['createdBy', 'createdByEmail', 'createdByName'],
    cashDevice: ['lastSeenAt'],
    cashDeviceEvent: ['createdBy', 'deviceId', 'occurredAt'],
    checklistStoreSetting: ['templateId'],
    checklistTemplateItem: ['templateId'],
    equipmentMaintenanceLog: ['performedBy', 'taskId'],
    equipmentMaintenanceTask: ['equipmentId'],
    equipmentMaintenanceTaskMenuItem: ['taskId'],
    manualPrintJob: [
      'createdBy',
      'errorCode',
      'finishedAt',
      'sentAt',
      'status',
    ],
    modifier: ['dailyLimitResetOn'],
    offer: ['dailyLimitResetOn'],
    order: ['heldModifierStock', 'heldOfferStock', 'pointsSettledAt'],
    orderQrSecret: ['previousSecret', 'secret'],
    orderReview: ['replyNotifiedAt'],
    partner: ['resultsTokenHash'],
    partnerCode: ['partnerId'],
    partnerSettlement: ['partnerId'],
    printer: ['digestHa1', 'lastSeenAt', 'pollGapsMs'],
    refund: [
      'ecpayRtnCode',
      'ecpayRtnMsg',
      'invoiceAttempts',
      'invoiceRetryAt',
      'operatorId',
    ],
    reservation: ['remindedAt', 'tableInUseNotifiedAt'],
    reservationTable: ['endAt', 'reservationId', 'startAt', 'status'],
    supplierBill: ['createdBy', 'dueNotifiedAt', 'overdueNotifiedAt'],
    tablet: ['createdBy', 'credentialHash', 'lastSeenAt'],
    team: ['memberCount'],
    waitlistTicket: ['idempotencyFingerprint', 'queuedAfter', 'rejoinedAt'],
  };

// 附屬表的異動記在父資源上，只記有變的欄位會看不出改的是哪一筆
export const AUDIT_IDENTITY_COLUMNS: Partial<
  Record<AuditLabelScope, string[]>
> = {
  catalogItemAddOn: ['addOnCatalogItemId', 'addOnCatalogSectionId'],
  catalogItemComboChoice: ['choiceCatalogItemId', 'choiceCatalogSectionId'],
  catalogItemModifierGroup: ['catalogModifierGroupId'],
  catalogMedia: ['image'],
  checklistTemplateItem: ['label'],
  customerReward: ['board', 'maxRank', 'milestoneSerial'],
  diningTable: ['tableNumber'],
  diningTableCombination: ['tableNumbers'],
  partnerCode: ['couponId'],
  partnerSettlement: ['month'],
  purchaseOrderItem: ['ingredientId'],
  recipeIngredient: ['ingredientId'],
  specialHours: ['validFrom', 'validThrough'],
  takeawayPackaging: ['servingTemperature', 'cupSize', 'cupSeal'],
};

type LabelSource = {
  table: AuditableTable;
  column: string;
  // column 是指向另一張表的 id 時，名稱取那一列的
  linked?: LabelSource;
};

// 本店的上架列、分類設定列與選項覆寫列沒有自己的名稱，標籤取它們連到的目錄列
const LISTING_LABEL = {
  table: menuItem,
  column: 'catalogItemId',
  linked: { table: catalogItem, column: 'name' },
} satisfies LabelSource;
const SECTION_SETTING_LABEL = {
  table: menuSection,
  column: 'catalogSectionId',
  linked: { table: catalogSection, column: 'name' },
} satisfies LabelSource;
const MODIFIER_OVERRIDE_LABEL = {
  table: modifier,
  column: 'catalogModifierId',
  linked: { table: catalogModifier, column: 'displayName' },
} satisfies LabelSource;

const FK_LABEL_SOURCES: Partial<
  Record<AuditLabelScope, Record<string, LabelSource>>
> = {
  announcement: {
    teamIds: { table: team, column: 'name' },
  },
  checklistStoreSetting: {
    excludedItemIds: { table: checklistTemplateItem, column: 'label' },
  },
  menuSection: {
    catalogSectionId: { table: catalogSection, column: 'name' },
    kitchenStationId: { table: kitchenStation, column: 'name' },
    menuId: { table: menu, column: 'name' },
  },
  menuItem: {
    catalogItemId: { table: catalogItem, column: 'name' },
    kitchenStationId: { table: kitchenStation, column: 'name' },
    menuId: { table: menu, column: 'name' },
  },
  offer: {
    menuItemId: LISTING_LABEL,
  },
  modifier: {
    catalogModifierId: { table: catalogModifier, column: 'displayName' },
    menuId: { table: menu, column: 'name' },
  },
  catalogSection: {
    parentCatalogSectionId: { table: catalogSection, column: 'name' },
  },
  catalogItem: {
    catalogSectionId: { table: catalogSection, column: 'name' },
  },
  catalogModifier: {
    catalogModifierGroupId: {
      table: catalogModifierGroup,
      column: 'displayName',
    },
  },
  catalogItemModifierGroup: {
    catalogItemId: { table: catalogItem, column: 'name' },
    catalogModifierGroupId: {
      table: catalogModifierGroup,
      column: 'displayName',
    },
  },
  prepaidPlan: {
    catalogItemId: { table: catalogItem, column: 'name' },
  },
  prepaidSetting: {
    invoiceOrganizationId: { table: organization, column: 'name' },
  },
  promotion: {
    applicableOrganizationIds: { table: organization, column: 'name' },
    catalogItemIds: { table: catalogItem, column: 'name' },
    catalogSectionIds: { table: catalogSection, column: 'name' },
  },
  catalogItemExcludedModifier: {
    catalogItemId: { table: catalogItem, column: 'name' },
    catalogModifierId: { table: catalogModifier, column: 'displayName' },
  },
  equipmentMaintenanceTaskMenuItem: {
    menuItemId: LISTING_LABEL,
  },
  catalogMedia: {
    catalogItemId: { table: catalogItem, column: 'name' },
    catalogModifierId: { table: catalogModifier, column: 'displayName' },
  },
  catalogModifierRule: {
    catalogModifierId: { table: catalogModifier, column: 'displayName' },
    otherCatalogModifierId: { table: catalogModifier, column: 'displayName' },
  },
  catalogItemAddOn: {
    addOnCatalogItemId: { table: catalogItem, column: 'name' },
    addOnCatalogSectionId: { table: catalogSection, column: 'name' },
    catalogItemId: { table: catalogItem, column: 'name' },
  },
  catalogItemComboGroup: {
    catalogItemId: { table: catalogItem, column: 'name' },
  },
  catalogItemComboChoice: {
    catalogItemComboGroupId: {
      table: catalogItemComboGroup,
      column: 'displayName',
    },
    choiceCatalogItemId: { table: catalogItem, column: 'name' },
    choiceCatalogSectionId: { table: catalogSection, column: 'name' },
  },
  order: {
    userId: { table: user, column: 'name' },
  },
  coupon: {
    applicableOrganizationIds: { table: organization, column: 'name' },
    menuItemIds: { table: catalogItem, column: 'name' },
    menuSectionIds: { table: catalogSection, column: 'name' },
    requiredMenuSectionIds: { table: catalogSection, column: 'name' },
  },
  customerReward: {
    couponId: { table: coupon, column: 'code' },
  },
  partner: {
    commissionPlanId: { table: partnerCommissionPlan, column: 'name' },
  },
  partnerCode: {
    couponId: { table: coupon, column: 'code' },
  },
  userCoupon: {
    couponId: { table: coupon, column: 'code' },
    grantedBy: { table: user, column: 'name' },
    orderId: { table: order, column: 'confirmationNumber' },
    userId: { table: user, column: 'name' },
  },
  invoice: {
    orderId: { table: order, column: 'confirmationNumber' },
  },
  ingredient: {
    supplierId: { table: supplier, column: 'name' },
  },
  recipe: {
    menuItemId: LISTING_LABEL,
  },
  recipeIngredient: {
    ingredientId: { table: ingredient, column: 'name' },
  },
  purchaseOrder: {
    supplierId: { table: supplier, column: 'name' },
  },
  supplierBill: {
    supplierId: { table: supplier, column: 'name' },
  },
  purchaseOrderItem: {
    ingredientId: { table: ingredient, column: 'name' },
  },
  refund: {
    orderId: { table: order, column: 'confirmationNumber' },
  },
  takeawayPackaging: {
    recipeId: { table: recipe, column: 'name' },
  },
  member: {
    userId: { table: user, column: 'name' },
  },
  invitation: {
    inviterId: { table: user, column: 'name' },
  },
  user: {
    impersonatedBy: { table: user, column: 'name' },
  },
  team: {
    member: { table: user, column: 'name' },
  },
  pointTransaction: {
    adjustedBy: { table: user, column: 'name' },
    userId: { table: user, column: 'name' },
  },
};

const asId = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;

const asLabel = (value: unknown): AuditResourceLabel | null =>
  typeof value === 'string' || (typeof value === 'object' && value !== null)
    ? (value as AuditResourceLabel)
    : null;

const compact = (...values: (string | null)[]): string[] =>
  values.filter((value): value is string => !!value);

const idsOf = (...values: unknown[]): string[] =>
  compact(...values.flat().map(asId));

const selectByIds = async (
  db: Pick<DrizzleDB, 'select'>,
  table: AuditableTable,
  ids: (string | null)[],
): Promise<Map<string, Row>> => {
  const unique = [...new Set(compact(...ids))];
  if (!unique.length) return new Map();

  const rows = await db.select().from(table).where(inArray(table.id, unique));

  return new Map(
    rows.flatMap((row) =>
      typeof row.id === 'string' ? [[row.id, row] as const] : [],
    ),
  );
};

const selectLabelsByIds = async (
  db: Pick<DrizzleDB, 'select'>,
  { table, column, linked }: LabelSource,
  ids: string[],
): Promise<Map<string, AuditResourceLabel>> => {
  if (!ids.length) return new Map();

  const valueColumn = getTableColumns(table)[column];
  const rows: { id: unknown; value: unknown }[] = await db
    .select({ id: table.id, value: valueColumn })
    .from(table)
    .where(inArray(table.id, ids));
  const found = new Set(rows.map(({ id }) => id));
  const missingIds = ids.filter((id) => !found.has(id));
  // 刪除的異動紀錄在刪完後才取名稱
  if (missingIds.length)
    rows.push(
      ...(await db
        .select({
          id: deletedRecord.recordId,
          value: sql<unknown>`${deletedRecord.data} -> ${valueColumn.name}`,
        })
        .from(deletedRecord)
        .where(
          and(
            eq(deletedRecord.tableName, getTableName(table)),
            inArray(deletedRecord.recordId, missingIds),
          ),
        )
        .orderBy(asc(deletedRecord.id))),
    );
  const linkedLabels = linked
    ? await selectLabelsByIds(
        db,
        linked,
        compact(...rows.map(({ value }) => asId(value))),
      )
    : null;

  return new Map(
    rows.flatMap(({ id, value }) => {
      const label = linkedLabels
        ? linkedLabels.get(asId(value) ?? '')
        : asLabel(value);

      return typeof id === 'string' && label ? [[id, label] as const] : [];
    }),
  );
};

export const resolveAuditLabels = async (
  db: Pick<DrizzleDB, 'select'>,
  resource: AuditedResource,
  rows: Map<string, Row | undefined>,
): Promise<Map<string, AuditLabel>> => {
  const missing = [...rows]
    .filter(([, row]) => !row)
    .map(([resourceId]) => resourceId);
  const fetched = await selectByIds(db, AUDIT_TABLES[resource], missing);

  const resolved = new Map<string, Row>();
  for (const [resourceId, row] of rows) {
    const value = row ?? fetched.get(resourceId);
    if (value) resolved.set(resourceId, value);
  }

  if (
    resource === 'menuItem' ||
    resource === 'menuSection' ||
    resource === 'modifier'
  ) {
    const source = {
      menuItem: LISTING_LABEL,
      menuSection: SECTION_SETTING_LABEL,
      modifier: MODIFIER_OVERRIDE_LABEL,
    }[resource];
    const labels = await selectLabelsByIds(
      db,
      source.linked,
      compact(...[...resolved.values()].map((row) => asId(row[source.column]))),
    );

    return new Map(
      [...resolved].map(([resourceId, row]) => {
        const catalogId = asId(row[source.column]);

        return [
          resourceId,
          {
            resourceLabel: labels.get(catalogId ?? '') ?? null,
            // 上架列的頁面以上架列 id 開啟，另外兩種以目錄列 id 開啟
            ancestorIds: resource === 'menuItem' ? [] : compact(catalogId),
          },
        ];
      }),
    );
  }

  if (resource === 'userCoupon') {
    const coupons = await selectByIds(
      db,
      coupon,
      [...resolved.values()].map(({ couponId }) => asId(couponId)),
    );

    return new Map(
      [...resolved].map(([resourceId, row]) => [
        resourceId,
        {
          resourceLabel: asLabel(coupons.get(asId(row.couponId) ?? '')?.code),
          ancestorIds: compact(asId(row.couponId)),
        },
      ]),
    );
  }

  if (resource === 'member') {
    const users = await selectByIds(
      db,
      user,
      [...resolved.values()].map(({ userId }) => asId(userId)),
    );

    return new Map(
      [...resolved].map(([resourceId, row]) => [
        resourceId,
        {
          resourceLabel: asLabel(users.get(asId(row.userId) ?? '')?.name),
          ancestorIds: [],
        },
      ]),
    );
  }

  if (resource === 'equipmentMaintenanceLog') {
    const tasks = await selectByIds(
      db,
      equipmentMaintenanceTask,
      [...resolved.values()].map(({ taskId }) => asId(taskId)),
    );

    return new Map(
      [...resolved].map(([resourceId, row]) => {
        const task = tasks.get(asId(row.taskId) ?? '');

        return [
          resourceId,
          {
            resourceLabel: asLabel(task?.name),
            ancestorIds: compact(asId(task?.equipmentId), asId(row.taskId)),
          },
        ];
      }),
    );
  }

  return new Map(
    [...resolved].map(([resourceId, row]) => {
      switch (resource) {
        case 'recipe':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.name),
              ancestorIds: compact(asId(row.menuItemId)),
            },
          ];
        case 'catalogItem':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.name),
              ancestorIds: compact(asId(row.catalogSectionId)),
            },
          ];
        case 'catalogItemComboGroup':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.displayName),
              ancestorIds: compact(asId(row.catalogItemId)),
            },
          ];
        case 'catalogModifier':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.displayName),
              ancestorIds: compact(asId(row.catalogModifierGroupId)),
            },
          ];
        case 'catalogModifierGroup':
          return [
            resourceId,
            { resourceLabel: asLabel(row.displayName), ancestorIds: [] },
          ];
        case 'order':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.confirmationNumber),
              ancestorIds: [],
            },
          ];
        case 'ingredientIncident':
          return [
            resourceId,
            { resourceLabel: asLabel(row.ingredientName), ancestorIds: [] },
          ];
        case 'coupon':
          return [
            resourceId,
            { resourceLabel: asLabel(row.code), ancestorIds: [] },
          ];
        case 'pointTransaction':
          return [resourceId, { resourceLabel: null, ancestorIds: [] }];
        case 'announcement':
          return [
            resourceId,
            { resourceLabel: asLabel(row.title), ancestorIds: [] },
          ];
        case 'banner':
        case 'storePhoto':
          return [
            resourceId,
            { resourceLabel: asLabel(row.alt), ancestorIds: [] },
          ];
        case 'waitlistTicket':
          return [
            resourceId,
            {
              resourceLabel:
                typeof row.prefix === 'string' && typeof row.number === 'number'
                  ? formatTicketNumber(row.prefix, row.number)
                  : null,
              ancestorIds: [],
            },
          ];
        case 'reservation':
          return [
            resourceId,
            { resourceLabel: asLabel(row.serviceDate), ancestorIds: [] },
          ];
        case 'equipmentMaintenanceTask':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.name),
              ancestorIds: compact(asId(row.equipmentId)),
            },
          ];
        case 'orderReview':
          return [
            resourceId,
            { resourceLabel: null, ancestorIds: compact(asId(row.orderId)) },
          ];
        case 'invoice':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.invoiceNumber),
              ancestorIds: compact(asId(row.orderId)),
            },
          ];
        case 'supplierBill':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.invoiceNumber),
              ancestorIds: compact(asId(row.supplierId)),
            },
          ];
        default:
          return [
            resourceId,
            { resourceLabel: asLabel(row.name), ancestorIds: [] },
          ];
      }
    }),
  );
};

export const resolveChangeLabels = async (
  db: Pick<DrizzleDB, 'select'>,
  entries: { scope: AuditLabelScope; changes: AuditChanges }[],
): Promise<(AuditChangeLabels | null)[]> => {
  const sourceOf = (scope: AuditLabelScope, field: string) =>
    FK_LABEL_SOURCES[scope]?.[field];
  const keyOf = ({ table, column }: LabelSource) =>
    `${getTableName(table)}.${column}`;

  // 同一張表會被多個欄位參照（addOn 的兩個品項欄位），依表分組才維持每張表一次查詢
  const grouped = new Map<string, { source: LabelSource; ids: Set<string> }>();

  for (const { scope, changes } of entries)
    for (const [field, { before, after }] of Object.entries(changes)) {
      const source = sourceOf(scope, field);
      if (!source) continue;

      const group = grouped.get(keyOf(source)) ?? { source, ids: new Set() };
      for (const id of idsOf(before, after)) group.ids.add(id);
      if (group.ids.size) grouped.set(keyOf(source), group);
    }

  if (!grouped.size) return entries.map(() => null);

  const labelsByKey = new Map(
    await Promise.all(
      [...grouped].map(
        async ([key, { source, ids }]) =>
          [key, await selectLabelsByIds(db, source, [...ids])] as const,
      ),
    ),
  );

  return entries.map(({ scope, changes }) => {
    const labels: AuditChangeLabels = {};

    for (const [field, { before, after }] of Object.entries(changes)) {
      const source = sourceOf(scope, field);
      if (!source) continue;

      const names = labelsByKey.get(keyOf(source));
      for (const id of idsOf(before, after)) {
        const label = names?.get(id);
        if (label) labels[field] = { ...labels[field], [id]: label };
      }
    }

    return Object.keys(labels).length ? labels : null;
  });
};
