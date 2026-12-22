import { getTableColumns, getTableName, inArray } from 'drizzle-orm';
import type { AnyPgTable, PgColumn } from 'drizzle-orm/pg-core';

import type {
  AuditChangeLabels,
  AuditChanges,
  AuditResource,
  AuditResourceLabel,
} from '../../db/schema/audit.js';
import { banner } from '../../db/schema/banners.js';
import { cashDevice, cashDeviceEvent } from '../../db/schema/cash-devices.js';
import {
  catalogItem,
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemComboGroup,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogModifierRule,
  catalogSection,
} from '../../db/schema/catalog.js';
import {
  checklistTemplate,
  checklistTemplateItem,
} from '../../db/schema/checklists.js';
import { coupon, userCoupon } from '../../db/schema/coupons.js';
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
  purchaseOrder,
  purchaseOrderItem,
  recipe,
  recipeIngredient,
  supplier,
} from '../../db/schema/inventory.js';
import { invoice } from '../../db/schema/invoices.js';
import { kitchenStation } from '../../db/schema/kitchen-stations.js';
import {
  menu,
  menuItem,
  menuItemAddOn,
  menuItemModifierGroup,
  menuSection,
  modifier,
  modifierGroup,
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
import { pointSetting, pointTransaction } from '../../db/schema/points.js';
import { printer } from '../../db/schema/printers.js';
import { refund } from '../../db/schema/refunds.js';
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

export type AuditLabelScope = AuditResource | AuditSubTable;

type AuditLabel = {
  resourceLabel: AuditResourceLabel | null;
  ancestorIds: string[];
};

export const AUDIT_TABLES: Record<AuditResource, AuditableTable> = {
  menu,
  menuSection,
  menuItem,
  menuItemAddOn,
  modifierGroup,
  modifier,
  menuItemModifierGroup,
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
};

export const AUDIT_SUB_TABLES: Record<AuditSubTable, AnyPgTable> = {
  catalogItemAddOn,
  catalogItemComboChoice,
  catalogItemExcludedModifier,
  catalogItemModifierGroup,
  catalogModifierRule,
  cashDeviceEvent,
  checklistTemplateItem,
  equipmentMaintenanceTaskMenuItem,
  invoiceSetting: organizationInvoiceSetting,
  offer,
  operatingType: organizationOperatingType,
  orderItem,
  orderQrSecret: organizationQrSecret,
  organizationWifi,
  paymentMerchant: organizationPaymentMerchant,
  printer,
  purchaseOrderItem,
  recipeIngredient,
  refund,
  specialHours: organizationSpecialHours,
  storeLayout,
};

export const AUDIT_KEY_COLUMNS: Partial<Record<AuditLabelScope, string>> = {
  invoiceSetting: 'organizationId',
  operatingType: 'organizationId',
  orderQrSecret: 'organizationId',
  organizationWifi: 'organizationId',
  paymentMerchant: 'organizationId',
  storeLayout: 'organizationId',
};

export const AUDIT_IGNORED_COLUMNS: Partial<Record<AuditLabelScope, string[]>> =
  {
    cashDevice: ['lastSeenAt'],
    cashDeviceEvent: ['createdBy', 'deviceId', 'occurredAt'],
    equipmentMaintenanceLog: ['performedBy', 'taskId'],
    equipmentMaintenanceTask: ['equipmentId'],
    equipmentMaintenanceTaskMenuItem: ['taskId'],
    invoiceSetting: ['encryptedHashIv', 'encryptedHashKey'],
    modifier: ['dailyLimitResetOn'],
    offer: ['dailyLimitResetOn'],
    order: ['heldModifierStock', 'heldOfferStock', 'pointsSettledAt'],
    orderQrSecret: ['previousSecret', 'secret'],
    orderReview: ['replyNotifiedAt'],
    paymentMerchant: ['encryptedHashIv', 'encryptedHashKey'],
    printer: ['digestHa1', 'lastSeenAt', 'pollGapsMs'],
    refund: [
      'ecpayRtnCode',
      'ecpayRtnMsg',
      'invoiceAttempts',
      'invoiceRetryAt',
      'operatorId',
    ],
    tablet: ['createdBy', 'credentialHash', 'lastSeenAt'],
    team: ['memberCount'],
  };

// 附屬表的異動記在父資源上，只記有變的欄位會看不出改的是哪一筆
export const AUDIT_IDENTITY_COLUMNS: Partial<
  Record<AuditLabelScope, string[]>
> = {
  catalogItemAddOn: ['addOnCatalogItemId', 'addOnCatalogSectionId'],
  catalogItemComboChoice: ['choiceCatalogItemId', 'choiceCatalogSectionId'],
  catalogItemModifierGroup: ['catalogModifierGroupId'],
  checklistTemplateItem: ['label'],
  purchaseOrderItem: ['ingredientId'],
  recipeIngredient: ['ingredientId'],
  specialHours: ['validFrom', 'validThrough'],
};

type LabelSource = { table: AuditableTable; column: string };

const FK_LABEL_SOURCES: Partial<
  Record<AuditLabelScope, Record<string, LabelSource>>
> = {
  menuSection: {
    catalogSectionId: { table: catalogSection, column: 'name' },
    kitchenStationId: { table: kitchenStation, column: 'name' },
    menuId: { table: menu, column: 'name' },
    parentSectionId: { table: menuSection, column: 'name' },
  },
  menuItem: {
    catalogItemId: { table: catalogItem, column: 'name' },
    kitchenStationId: { table: kitchenStation, column: 'name' },
    menuId: { table: menu, column: 'name' },
    menuSectionId: { table: menuSection, column: 'name' },
  },
  offer: {
    menuItemId: { table: menuItem, column: 'name' },
    menuSectionId: { table: menuSection, column: 'name' },
  },
  menuItemAddOn: {
    addOnMenuItemId: { table: menuItem, column: 'name' },
    addOnMenuSectionId: { table: menuSection, column: 'name' },
    menuItemId: { table: menuItem, column: 'name' },
  },
  modifierGroup: {
    menuId: { table: menu, column: 'name' },
  },
  modifier: {
    catalogModifierId: { table: catalogModifier, column: 'displayName' },
    menuId: { table: menu, column: 'name' },
    modifierGroupId: { table: modifierGroup, column: 'displayName' },
  },
  menuItemModifierGroup: {
    menuItemId: { table: menuItem, column: 'name' },
    modifierGroupId: { table: modifierGroup, column: 'displayName' },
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
  catalogItemExcludedModifier: {
    catalogItemId: { table: catalogItem, column: 'name' },
    catalogModifierId: { table: catalogModifier, column: 'displayName' },
  },
  equipmentMaintenanceTaskMenuItem: {
    menuItemId: { table: menuItem, column: 'name' },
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
    menuItemId: { table: menuItem, column: 'name' },
  },
  recipeIngredient: {
    ingredientId: { table: ingredient, column: 'name' },
  },
  purchaseOrder: {
    supplierId: { table: supplier, column: 'name' },
  },
  purchaseOrderItem: {
    ingredientId: { table: ingredient, column: 'name' },
  },
  refund: {
    orderId: { table: order, column: 'confirmationNumber' },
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

// 本店的上架列、分類設定列與選項覆寫列沒有自己的名稱，標籤取它們連到的目錄列
const CATALOG_LABELS = new Map<
  AuditableTable,
  { link: string; source: LabelSource }
>([
  [
    menuItem,
    { link: 'catalogItemId', source: { table: catalogItem, column: 'name' } },
  ],
  [
    menuSection,
    {
      link: 'catalogSectionId',
      source: { table: catalogSection, column: 'name' },
    },
  ],
  [
    modifier,
    {
      link: 'catalogModifierId',
      source: { table: catalogModifier, column: 'displayName' },
    },
  ],
]);

const catalogLabelsOf = async (
  db: Pick<DrizzleDB, 'select'>,
  table: AuditableTable,
  rows: [string, Row][],
): Promise<Map<string, AuditResourceLabel>> => {
  const catalog = CATALOG_LABELS.get(table);
  const links = catalog
    ? rows.flatMap(([id, row]) => {
        const link = asId(row[catalog.link]);

        return link ? [[id, link] as const] : [];
      })
    : [];
  if (!catalog || !links.length) return new Map();

  const labels = await selectLabelsByIds(
    db,
    catalog.source,
    links.map(([, link]) => link),
  );

  return new Map(
    links.flatMap(([id, link]) => {
      const label = labels.get(link);

      return label ? [[id, label] as const] : [];
    }),
  );
};

const selectLabelsByIds = async (
  db: Pick<DrizzleDB, 'select'>,
  { table, column }: LabelSource,
  ids: string[],
): Promise<Map<string, AuditResourceLabel>> => {
  const columns = getTableColumns(table);
  const link = CATALOG_LABELS.get(table)?.link;
  const rows = await db
    .select({
      id: table.id,
      label: columns[column],
      ...(link && { [link]: columns[link] }),
    })
    .from(table)
    .where(inArray(table.id, ids));
  const unlabeled = rows.flatMap((row): [string, Row][] =>
    typeof row.id === 'string' && !asLabel(row.label) ? [[row.id, row]] : [],
  );
  const catalogLabels = unlabeled.length
    ? await catalogLabelsOf(db, table, unlabeled)
    : new Map<string, AuditResourceLabel>();

  return new Map(
    rows.flatMap(({ id, label }) => {
      const value =
        asLabel(label) ??
        (typeof id === 'string' ? catalogLabels.get(id) : undefined);

      return typeof id === 'string' && value ? [[id, value] as const] : [];
    }),
  );
};

// 連結表與 userCoupon 自己沒有名稱，標籤在一跳之外；巢狀路由還要品項所屬的分類。
// 一個 resource 最多兩次批次查詢，不會隨列數增加
const resolveLinked = async (
  db: Pick<DrizzleDB, 'select'>,
  resource: 'menuItemAddOn' | 'menuItemModifierGroup' | 'userCoupon',
  rows: Map<string, Row>,
): Promise<Map<string, AuditLabel>> => {
  const entries = [...rows];

  if (resource === 'userCoupon') {
    const coupons = await selectByIds(
      db,
      coupon,
      entries.map(([, row]) => asId(row.couponId)),
    );

    return new Map(
      entries.map(([id, row]) => [
        id,
        {
          resourceLabel: asLabel(coupons.get(asId(row.couponId) ?? '')?.code),
          ancestorIds: compact(asId(row.couponId)),
        },
      ]),
    );
  }

  const isAddOn = resource === 'menuItemAddOn';
  const [hosts, targets, sections] = await Promise.all([
    selectByIds(
      db,
      menuItem,
      entries.map(([, row]) => asId(row.menuItemId)),
    ),
    isAddOn
      ? selectByIds(
          db,
          menuItem,
          entries.map(([, row]) => asId(row.addOnMenuItemId)),
        )
      : selectByIds(
          db,
          modifierGroup,
          entries.map(([, row]) => asId(row.modifierGroupId)),
        ),
    isAddOn
      ? selectByIds(
          db,
          menuSection,
          entries.map(([, row]) => asId(row.addOnMenuSectionId)),
        )
      : new Map<string, Row>(),
  ]);

  return new Map(
    entries.map(([id, row]) => {
      const host = hosts.get(asId(row.menuItemId) ?? '');
      const target = targets.get(
        asId(isAddOn ? row.addOnMenuItemId : row.modifierGroupId) ?? '',
      );

      return [
        id,
        {
          resourceLabel: asLabel(
            isAddOn
              ? (target?.name ??
                  sections.get(asId(row.addOnMenuSectionId) ?? '')?.name)
              : target?.displayName,
          ),
          ancestorIds: compact(asId(host?.menuSectionId), asId(row.menuItemId)),
        },
      ];
    }),
  );
};

export const resolveAuditLabels = async (
  db: Pick<DrizzleDB, 'select'>,
  resource: AuditResource,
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
    resource === 'menuItemAddOn' ||
    resource === 'menuItemModifierGroup' ||
    resource === 'userCoupon'
  )
    return resolveLinked(db, resource, resolved);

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

  const catalogLabels = await catalogLabelsOf(
    db,
    AUDIT_TABLES[resource],
    [...resolved].filter(([, row]) => !asLabel(row.name ?? row.displayName)),
  );

  return new Map(
    [...resolved].map(([resourceId, row]) => {
      switch (resource) {
        case 'menuItem':
          return [
            resourceId,
            {
              resourceLabel:
                asLabel(row.name) ?? catalogLabels.get(resourceId) ?? null,
              ancestorIds: [],
            },
          ];
        case 'menuSection':
          return [
            resourceId,
            {
              resourceLabel:
                asLabel(row.name) ?? catalogLabels.get(resourceId) ?? null,
              ancestorIds: compact(asId(row.catalogSectionId)),
            },
          ];
        case 'modifier':
          return [
            resourceId,
            {
              resourceLabel:
                asLabel(row.displayName) ??
                catalogLabels.get(resourceId) ??
                null,
              ancestorIds: compact(asId(row.catalogModifierId)),
            },
          ];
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
        case 'catalogModifier':
          return [
            resourceId,
            {
              resourceLabel: asLabel(row.displayName),
              ancestorIds: compact(asId(row.catalogModifierGroupId)),
            },
          ];
        case 'modifierGroup':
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
        case 'coupon':
          return [
            resourceId,
            { resourceLabel: asLabel(row.code), ancestorIds: [] },
          ];
        case 'pointTransaction':
          return [resourceId, { resourceLabel: null, ancestorIds: [] }];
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
