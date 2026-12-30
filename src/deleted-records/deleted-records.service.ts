import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';

import { EventEmitter2 } from '@nestjs/event-emitter';

import {
  and,
  asc,
  eq,
  getTableName,
  ilike,
  inArray,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import type {
  RestoredRecord,
  Transaction,
} from '../attendance/attendance-audit.js';
import { AttendanceEmployeesService } from '../attendance/attendance-employees.service.js';
import { AttendanceLeavesService } from '../attendance/attendance-leaves.service.js';
import { AttendanceParentalService } from '../attendance/attendance-parental.service.js';
import { AttendanceShiftTypesService } from '../attendance/attendance-shift-types.service.js';
import { isAuthorized } from '../auth/permissions.js';
import { isRestoredMediaValid } from '../catalog/catalog-media.js';
import { organizationIdsListing } from '../catalog/catalog-menu-events.service.js';
import { assertRestoredOptions } from '../catalog/catalog.service.js';
import { platformDateString } from '../common/constants/timezone.js';
import type { AuditSubTable } from '../common/decorators/audit.decorator.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import { diffAuditRows } from '../common/utils/audit-diff.js';
import {
  AUDIT_IGNORED_COLUMNS,
  resolveAuditLabels,
  resolveChangeLabels,
} from '../common/utils/audit-resources.js';
import {
  buildFilterCondition,
  buildLocalizedTextFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import { pgErrorCode } from '../common/utils/pg-errors.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import {
  ATTENDANCE_LEGAL_STATUSES,
  ATTENDANCE_TERMINATION_REASONS,
  attendanceEmployee,
} from '../db/schema/attendance.js';
import { auditLog, type AuditedResource } from '../db/schema/audit.js';
import { deletedRecord } from '../db/schema/deleted-records.js';
import type { LocalizedText } from '../db/schema/enums.js';
import { ingredient } from '../db/schema/inventory.js';
import { menu } from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import { PAYROLL_EARNING_CATEGORIES } from '../db/schema/payroll.js';
import type { Promotion } from '../db/schema/promotions.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  MENU_UPDATED_EVENT,
  type MenuUpdatedEvent,
} from '../events/menu-updated.event.js';
import { SWEPT_IMAGE_COLUMNS } from '../images/image-orphans.service.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { isStorableImageDataUrl } from '../images/image-url.js';
import { IngredientPriceHistoryService } from '../inventory/ingredient-price-history.service.js';
import { isClosedWritable } from '../menus/guards/roles.guard.js';
import { PayrollEarningsService } from '../payroll/payroll-earnings.service.js';
import { promotionOrganizationIds } from '../promotions/item-promotion.js';
import {
  asBoolean,
  asNumber,
  asPeriods,
  asString,
  asStrings,
  toCamelRow,
} from './deleted-row.js';

import {
  LABEL_COLUMNS,
  RESTORABLE_TABLES,
  RESTORE_PERMISSIONS,
  SERVICE_RESTORED_TABLES,
  UNTRACKED_TABLES,
  type RestorableTable,
} from './deleted-record-tables.js';
import {
  DELETED_RECORD_DATE_FILTER_FIELDS,
  DELETED_RECORD_ENUM_FILTER_FIELDS,
  DELETED_RECORD_STRING_FILTER_FIELDS,
  type DeletedRecordBatchResponseDto,
  type DeletedRecordRestoreBlockedBy,
  type DeletedRecordPaginationQueryDto,
} from './dto/deleted-record-batch.dto.js';
import { conflictError, notFoundError } from './deleted-record-errors.js';
import {
  isPreDeletedChild,
  preDeletedChildCondition,
} from './request-batch.js';
import { relinkReferences } from './set-null-references.js';

const RETENTION_DAYS = 30;

const retentionCutoff = () => {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - RETENTION_DAYS);
  return cutoff;
};

type Row = typeof deletedRecord.$inferSelect;

type Actor = { id: string; name: string; email: string };

type RestoreScope = {
  organizationId: string;
  role: string;
  closed: boolean;
};

const restorableTablesFor = (role: string) =>
  Object.entries(RESTORE_PERMISSIONS).flatMap(([table, action]) =>
    action && isAuthorized(role, action) ? [table] : [],
  );

export const canRestoreAnything = (role: string) =>
  RESTORABLE_TABLES.some((table) => restorableTablesFor(role).includes(table));

const grantsOwner = (rows: Pick<Row, 'tableName' | 'data'>[]) =>
  rows.some(
    ({ tableName, data }) =>
      (tableName === 'member' || tableName === 'invitation') &&
      (asString(data.role) ?? '')
        .split(',')
        .map((role) => role.trim())
        .includes('owner'),
  );

const restoreBlockedBy = (
  tables: string[],
  scope: RestoreScope,
  restoresOwner: boolean,
): DeletedRecordRestoreBlockedBy | null => {
  if (restoresOwner && scope.role !== 'owner') return 'ownerOnly';

  const required = tables.map((table) => RESTORE_PERMISSIONS[table]);
  if (!required.length || required.some((action) => !action))
    return 'forbidden';

  const action: Record<string, string[]> = {};
  for (const entry of required)
    for (const [resource, verbs] of Object.entries(entry ?? {}))
      action[resource] = [...new Set([...(action[resource] ?? []), ...verbs])];

  if (!isAuthorized(scope.role, action)) return 'forbidden';

  return scope.closed && !isClosedWritable(action) ? 'closed' : null;
};

const grantsRevokedPlatformAdmin = (row: string) => sql`(
  ${sql.identifier(row)}.table_name IN ('member', 'team_member')
  AND EXISTS (
    SELECT 1 FROM deleted_record grant_member
    WHERE grant_member.batch_id = ${sql.identifier(row)}.batch_id
      AND (
        grant_member.id = ${sql.identifier(row)}.id
        OR (
          ${sql.identifier(row)}.table_name = 'team_member'
          AND ${sql.identifier(row)}.data ->> 'user_id' = grant_member.data ->> 'user_id'
          AND COALESCE(
            (
              SELECT grant_team.data ->> 'organization_id' FROM deleted_record grant_team
              WHERE grant_team.batch_id = grant_member.batch_id
                AND grant_team.table_name = 'team'
                AND grant_team.record_id = ${sql.identifier(row)}.data ->> 'team_id'
            ),
            (SELECT grant_team.organization_id FROM team grant_team WHERE grant_team.id = ${sql.identifier(row)}.data ->> 'team_id')
          ) = grant_member.data ->> 'organization_id'
        )
      )
      AND grant_member.table_name = 'member'
      AND (grant_member.data ->> 'joined_as_platform_admin')::boolean
      AND COALESCE(
        (
          SELECT grant_user.data ->> 'role' FROM deleted_record grant_user
          WHERE grant_user.batch_id = grant_member.batch_id
            AND grant_user.table_name = 'user'
            AND grant_user.data ->> 'id' = grant_member.data ->> 'user_id'
        ),
        (SELECT grant_user.role FROM "user" grant_user WHERE grant_user.id = grant_member.data ->> 'user_id')
      ) IS DISTINCT FROM 'admin'
  )
)`;

const restoreState = (
  tables: string[],
  restoresOwner: boolean,
  revokedPlatformAdmin: boolean,
  scope?: RestoreScope,
) => {
  const blockedBy =
    (scope ? restoreBlockedBy(tables, scope, restoresOwner) : null) ??
    (revokedPlatformAdmin ? 'revokedPlatformAdmin' : null);

  return { canRestore: !blockedBy, restoreBlockedBy: blockedBy };
};

type RestoreAuditTarget = {
  resource: AuditedResource;
  via?: { scope: AuditSubTable; ownerColumn: string };
  membership?: { ownerColumn: string; memberColumn: string };
};

const AUDIT_TARGETS: Partial<
  Record<
    RestorableTable,
    RestoreAuditTarget | ((data: Record<string, unknown>) => RestoreAuditTarget)
  >
> = {
  banner: { resource: 'banner' },
  cash_device: { resource: 'cashDevice' },
  equipment: { resource: 'equipment' },
  equipment_maintenance_task: { resource: 'equipmentMaintenanceTask' },
  kitchen_station: { resource: 'kitchenStation' },
  operating_cost: { resource: 'operatingCost' },
  partner: { resource: 'partner' },
  partner_commission_plan: { resource: 'partnerCommissionPlan' },
  prepaid_plan: { resource: 'prepaidPlan' },
  promotion: { resource: 'promotion' },
  catalog_item: { resource: 'catalogItem' },
  catalog_item_add_on: { resource: 'catalogItemAddOn' },
  catalog_item_combo_group: { resource: 'catalogItemComboGroup' },
  catalog_item_modifier_group: { resource: 'catalogItemModifierGroup' },
  catalog_media: ({ catalog_item_id }) =>
    catalog_item_id
      ? {
          resource: 'catalogItem',
          via: { scope: 'catalogMedia', ownerColumn: 'catalog_item_id' },
        }
      : {
          resource: 'catalogModifier',
          via: { scope: 'catalogMedia', ownerColumn: 'catalog_modifier_id' },
        },
  catalog_modifier: { resource: 'catalogModifier' },
  catalog_modifier_group: { resource: 'catalogModifierGroup' },
  catalog_section: { resource: 'catalogSection' },
  store_photo: { resource: 'storePhoto' },
  coupon: { resource: 'coupon' },
  ingredient: { resource: 'ingredient' },
  invitation: { resource: 'invitation' },
  member: { resource: 'member' },
  menu_item: { resource: 'menuItem' },
  menu_section: { resource: 'menuSection' },
  modifier: { resource: 'modifier' },
  offer: {
    resource: 'menuItem',
    via: { scope: 'offer', ownerColumn: 'menu_item_id' },
  },
  organization: { resource: 'organization' },
  recipe: { resource: 'recipe' },
  recipe_ingredient: {
    resource: 'recipe',
    via: { scope: 'recipeIngredient', ownerColumn: 'recipe_id' },
  },
  supplier: { resource: 'supplier' },
  supplier_bill: { resource: 'supplierBill' },
  team: { resource: 'team' },
  team_member: {
    resource: 'team',
    membership: { ownerColumn: 'team_id', memberColumn: 'user_id' },
  },
  user: { resource: 'user' },
};

const MENU_TABLES = new Set<string>([
  'menu_section',
  'menu_item',
  'offer',
  'modifier',
]);
const MENU_LABEL_TABLES = new Set<string>(['recipe', 'recipe_ingredient']);

const isRestorable = (table: string): table is RestorableTable =>
  (RESTORABLE_TABLES as readonly string[]).includes(table);

const isLocalizedText = (value: unknown): value is LocalizedText =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((text) => typeof text === 'string');

const asLabel = (value: unknown): string | LocalizedText | null =>
  (typeof value === 'string' && value) || isLocalizedText(value) ? value : null;

const getLabel = (data: Row['data']): string | LocalizedText | null => {
  for (const column of LABEL_COLUMNS) {
    const label = asLabel(data[column]);
    if (label) return label;
  }

  return null;
};

const labelContains = (label: SQL, value: string) => sql`CASE
  WHEN jsonb_typeof(${label}) = 'object'
    THEN ${buildLocalizedTextFilterCondition(label, 'contains', value)}
  ELSE ${ilike(sql`(${label} #>> '{}')`, `%${escapeLike(value)}%`)}
END`;

const linkedValueOf = (table: string, column: string, id: SQL) => sql`
  COALESCE(
    (SELECT to_jsonb(${sql.identifier(column)}) FROM ${sql.identifier(table)} WHERE id = ${id}),
    (
      SELECT NULLIF(data -> ${column}, 'null'::jsonb) FROM deleted_record
      WHERE table_name = ${table} AND record_id = ${id}
        AND ${id} IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM ${sql.identifier(table)} live WHERE live.id = ${id})
      ORDER BY id DESC LIMIT 1
    )
  )`;

// 沒有自己名稱的列（本店的上架列、分類設定列、選項覆寫列與各種連結列）取它們連到的列的名稱（那一列也刪了就取它的刪除紀錄）
const linkedLabelOf = (tableName: SQL, data: SQL) => sql`
  CASE ${tableName}
    WHEN 'banner' THEN
      CASE WHEN NULLIF(${data} -> 'alt', 'null'::jsonb) IS NULL THEN ${data} -> 'url' END
    WHEN 'catalog_item_add_on' THEN COALESCE(
      ${linkedValueOf('catalog_item', 'name', sql`${data} ->> 'add_on_catalog_item_id'`)},
      ${linkedValueOf('catalog_section', 'name', sql`${data} ->> 'add_on_catalog_section_id'`)}
    )
    WHEN 'catalog_item_modifier_group' THEN ${linkedValueOf('catalog_modifier_group', 'display_name', sql`${data} ->> 'catalog_modifier_group_id'`)}
    WHEN 'catalog_media' THEN COALESCE(
      ${linkedValueOf('catalog_item', 'name', sql`${data} ->> 'catalog_item_id'`)},
      ${linkedValueOf('catalog_modifier', 'display_name', sql`${data} ->> 'catalog_modifier_id'`)}
    )
    WHEN 'menu_item' THEN ${linkedValueOf('catalog_item', 'name', sql`${data} ->> 'catalog_item_id'`)}
    WHEN 'menu_section' THEN ${linkedValueOf('catalog_section', 'name', sql`${data} ->> 'catalog_section_id'`)}
    WHEN 'modifier' THEN ${linkedValueOf('catalog_modifier', 'display_name', sql`${data} ->> 'catalog_modifier_id'`)}
    WHEN 'recipe_ingredient' THEN ${linkedValueOf('ingredient', 'name', sql`${data} ->> 'ingredient_id'`)}
    WHEN 'supplier_bill' THEN COALESCE(
      NULLIF(${data} -> 'invoice_number', 'null'::jsonb),
      ${linkedValueOf('supplier', 'name', sql`${data} ->> 'supplier_id'`)}
    )
  END`;

const organizationIdOf = (tableName: SQL, recordId: SQL, data: SQL) => sql`
  COALESCE(
    CASE WHEN ${tableName} = 'organization' THEN ${recordId} END,
    ${data} ->> 'organization_id',
    ${data} ->> 'seller_id',
    (SELECT organization_id FROM recipe WHERE id = ${data} ->> 'recipe_id'),
    (SELECT organization_id FROM team WHERE id = ${data} ->> 'team_id'),
    (SELECT organization_id FROM equipment WHERE id = ${data} ->> 'equipment_id'),
    (
      SELECT m.organization_id FROM menu m
      WHERE m.id = COALESCE(
        ${data} ->> 'menu_id',
        (SELECT menu_id FROM menu_item WHERE id = ${data} ->> 'menu_item_id')
      )
    ),
    ${data} ->> 'owner_organization_id',
    (SELECT owner_organization_id FROM catalog_item WHERE id = ${data} ->> 'catalog_item_id'),
    (
      SELECT owner_organization_id FROM catalog_modifier_group
      WHERE id = COALESCE(
        ${data} ->> 'catalog_modifier_group_id',
        (SELECT catalog_modifier_group_id FROM catalog_modifier WHERE id = ${data} ->> 'catalog_modifier_id')
      )
    )
  )
`;

@Injectable()
export class DeletedRecordsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(DeletedRecordsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly attendanceEmployees: AttendanceEmployeesService,
    private readonly attendanceLeaves: AttendanceLeavesService,
    private readonly attendanceParental: AttendanceParentalService,
    private readonly attendanceShiftTypes: AttendanceShiftTypesService,
    private readonly eventEmitter: EventEmitter2,
    private readonly imageStorage: ImageStorageService,
    private readonly payrollEarnings: PayrollEarningsService,
    private readonly ingredientPriceHistory: IngredientPriceHistoryService,
  ) {}

  async onApplicationBootstrap() {
    try {
      const { rows } = await this.db.execute<{ table: string }>(sql`
        SELECT t.tablename AS table
        FROM pg_tables t
        WHERE t.schemaname = 'public'
          AND t.tablename NOT IN (${sql.join(
            UNTRACKED_TABLES.map((table) => sql`${table}`),
            sql`, `,
          )})
          AND NOT EXISTS (
            SELECT 1 FROM pg_trigger g
            JOIN pg_class c ON c.oid = g.tgrelid
            WHERE c.relname = t.tablename
              AND g.tgname = 'record_deleted_row'
          )
      `);

      if (rows.length)
        this.logger.warn(
          `以下資料表刪除時不會留存，請補上 record_deleted_row trigger：${rows
            .map(({ table }) => table)
            .join(', ')}`,
        );
    } catch (error) {
      this.logger.error('檢查刪除留存 trigger 失敗', error);
    }
  }

  async list(
    {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    }: DeletedRecordPaginationQueryDto,
    scope?: RestoreScope,
  ): Promise<{
    data: DeletedRecordBatchResponseDto[];
    total: number;
  }> {
    const restorable = sql.join(
      RESTORABLE_TABLES.map((table) => sql`${table}`),
      sql`, `,
    );

    const roots = sql`
      SELECT DISTINCT ON (d.batch_id) d.*
      FROM deleted_record d
      WHERE d.table_name IN (${restorable})
        AND d.deleted_at >= ${utcTimestampParam(retentionCutoff())}
        ${
          scope
            ? sql`
              AND ${organizationIdOf(sql`d.table_name`, sql`d.record_id`, sql`d.data`)} = ${scope.organizationId}
              AND NOT EXISTS (
                SELECT 1 FROM deleted_record other
                WHERE other.batch_id = d.batch_id
                  AND (other.id = d.id OR NOT ${grantsRevokedPlatformAdmin('other')})
                  AND other.table_name NOT IN (${sql.join(
                    [...restorableTablesFor(scope.role), ''].map(
                      (table) => sql`${table}`,
                    ),
                    sql`, `,
                  )})
              )`
            : sql``
        }
      ORDER BY d.batch_id, ${preDeletedChildCondition('d')}, d.id
    `;

    const fieldMap: Record<string, SQL> = {
      organizationName: sql`l.organization_name`,
      tableName: sql`l.table_name`,
      deletedAt: sql`l.deleted_at_utc`,
    };

    const where = and(
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            DELETED_RECORD_STRING_FILTER_FIELDS,
            DELETED_RECORD_DATE_FILTER_FIELDS,
            DELETED_RECORD_ENUM_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: DELETED_RECORD_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ...LABEL_COLUMNS.map((column) =>
            labelContains(sql`(l.data -> ${column})`, value),
          ),
          labelContains(sql`l.linked_label`, value),
          ilike(sql`l.user_name`, `%${escapeLike(value)}%`),
          ilike(sql`l.deleter ->> 'name'`, `%${escapeLike(value)}%`),
          ilike(sql`l.deleter ->> 'email'`, `%${escapeLike(value)}%`),
          ilike(localTimeText(sql`l.deleted_at_utc`), `%${escapeLike(value)}%`),
          ...(scope
            ? []
            : [ilike(sql`l.organization_name`, `%${escapeLike(value)}%`)]),
        ],
      }),
    );

    const restoredWithRoot = (row: string) =>
      sql`(${sql.identifier(row)}.id = r.id OR NOT ${grantsRevokedPlatformAdmin(row)})`;

    const listed = sql`
      WITH roots AS (${roots}), listed AS (
        SELECT
          r.batch_id,
          r.deleted_at AT TIME ZONE 'UTC' AS deleted_at,
          r.deleted_at AS deleted_at_utc,
          r.table_name,
          r.record_id,
          r.data,
          (SELECT count(*)::int - 1 FROM deleted_record d WHERE d.batch_id = r.batch_id AND ${restoredWithRoot('d')}) AS related_count,
          (SELECT array_agg(DISTINCT t.table_name) FROM deleted_record t WHERE t.batch_id = r.batch_id AND ${restoredWithRoot('t')}) AS tables,
          EXISTS (
            SELECT 1 FROM deleted_record m
            WHERE m.batch_id = r.batch_id
              AND ${restoredWithRoot('m')}
              AND m.table_name IN ('member', 'invitation')
              AND 'owner' = ANY (
                SELECT trim(role) FROM unnest(string_to_array(m.data ->> 'role', ',')) AS role
              )
          ) AS restores_owner,
          ${grantsRevokedPlatformAdmin('r')} AS restores_revoked_platform_admin,
          COALESCE(
            o.name,
            CASE WHEN r.table_name = 'organization' THEN r.data ->> 'name' END
          ) AS organization_name,
          u.name AS user_name,
          ${linkedLabelOf(sql`r.table_name`, sql`r.data`)} AS linked_label,
          (
            SELECT jsonb_build_object('name', name, 'email', email) FROM (
              (
                SELECT 0 AS source, a.actor_name AS name, a.actor_email AS email FROM audit_log a
                WHERE (
                    (a.resource_id = r.record_id AND a.action = 'delete')
                    OR a.resource_id IN (
                      r.data ->> 'team_id',
                      r.data ->> 'menu_item_id',
                      CASE WHEN r.table_name IN ('catalog_item_add_on', 'catalog_item_modifier_group', 'catalog_media')
                        THEN COALESCE(r.data ->> 'catalog_item_id', r.data ->> 'catalog_modifier_id')
                      END,
                      r.data ->> 'recipe_id'
                    )
                  )
                  AND a.created_at BETWEEN r.deleted_at - interval '1 minute' AND r.deleted_at + interval '1 minute'
                ORDER BY abs(extract(epoch FROM a.created_at - r.deleted_at))
                LIMIT 1
              )
              UNION ALL
              (
                SELECT 1 AS source, actor.name, actor.email FROM attendance_audit aa
                JOIN "user" actor ON actor.id = aa.actor_id
                WHERE aa.resource_id = r.record_id
                  AND aa.created_at BETWEEN r.deleted_at - interval '1 minute' AND r.deleted_at + interval '1 minute'
                ORDER BY abs(extract(epoch FROM aa.created_at - r.deleted_at))
                LIMIT 1
              )
            ) candidates
            ORDER BY source
            LIMIT 1
          ) AS deleter
        FROM roots r
        LEFT JOIN organization o
          ON o.id = ${organizationIdOf(sql`r.table_name`, sql`r.record_id`, sql`r.data`)}
        LEFT JOIN "user" u ON u.id = COALESCE(
          r.data ->> 'user_id',
          (SELECT e.user_id FROM attendance_employee e WHERE e.id = r.data ->> 'employee_id')
        )
      )
      SELECT * FROM listed l
      ${where ? sql`WHERE ${where}` : sql``}
    `;

    const direction = sql.raw(sortDirection === 'desc' ? 'DESC' : 'ASC');

    const [{ rows }, { rows: totals }] = await Promise.all([
      this.db.execute<{
        batch_id: string;
        deleted_at: Date;
        table_name: string;
        record_id: string | null;
        data: Row['data'];
        related_count: number;
        organization_name: string | null;
        user_name: string | null;
        linked_label: unknown;
        deleter: { name: string; email: string } | null;
        tables: string[];
        restores_owner: boolean;
        restores_revoked_platform_admin: boolean;
      }>(sql`
        ${listed}
        ORDER BY ${sortBy ? sql`${fieldMap[sortBy]} ${direction} NULLS LAST, ` : sql``}l.deleted_at DESC, l.batch_id DESC
        LIMIT ${sql.raw(String(limit))} OFFSET ${sql.raw(String(offset))}
      `),
      this.db.execute<{ total: number }>(
        sql`SELECT count(*)::int AS total FROM (${listed}) filtered`,
      ),
    ]);

    return {
      data: rows.flatMap((row) =>
        isRestorable(row.table_name)
          ? [
              {
                batchId: Number(row.batch_id),
                deletedAt: row.deleted_at,
                tableName: row.table_name,
                recordId: row.record_id,
                label:
                  getLabel(row.data) ??
                  asLabel(row.linked_label) ??
                  row.user_name,
                organizationName: row.organization_name,
                relatedCount: row.related_count,
                deletedBy: row.deleter?.name ?? null,
                deletedByEmail: row.deleter?.email ?? null,
                ...restoreState(
                  row.tables,
                  row.restores_owner,
                  row.restores_revoked_platform_admin,
                  scope,
                ),
              },
            ]
          : [],
      ),
      total: totals[0]?.total ?? 0,
    };
  }

  async restore(
    batchIds: number[],
    actor: Actor,
    scope?: RestoreScope,
  ): Promise<void> {
    const batches = (
      await Promise.all(
        batchIds.map(async (batchId) => {
          const loaded = await this.loadBatch(batchId, scope);
          const restored = await this.storeDataUrlImages(loaded.restored);

          return {
            ...loaded,
            root:
              restored.find(({ id }) => id === loaded.root.id) ?? loaded.root,
            restored,
          };
        }),
      )
    ).toSorted((a, b) => b.root.id - a.root.id);

    try {
      await this.db.transaction(async (tx) => {
        for (const { root, batch, restored } of batches) {
          if (SERVICE_RESTORED_TABLES.has(root.tableName)) {
            await this.restoreThroughService(
              root,
              batch,
              actor,
              scope?.role ?? 'owner',
              tx,
            );
            continue;
          }

          await this.insertRows(tx, restored);
          for (const row of restored) await this.relink(tx, row, actor);
          await tx.delete(deletedRecord).where(
            inArray(
              deletedRecord.id,
              batch.map(({ id }) => id),
            ),
          );
        }
        const restoredRows = batches.flatMap(({ restored }) => restored);
        await this.assertCatalogOptions(tx, restoredRows);
        await this.assertCatalogMedia(tx, restoredRows);
      });
    } catch (error) {
      throw this.toRestoreError(error);
    }

    await Promise.all(
      batches
        .filter(({ root }) => !SERVICE_RESTORED_TABLES.has(root.tableName))
        .map(async ({ root, restored }) => {
          try {
            const organizationId = await this.resolveOrganizationId(root);

            for (const id of await this.menuOrganizationIds(
              root,
              restored,
              organizationId,
            ))
              this.eventEmitter.emit(MENU_UPDATED_EVENT, {
                organizationId: id,
              } satisfies MenuUpdatedEvent);

            await this.writeRestoreAudit(root, organizationId, actor);
          } catch (error) {
            this.logger.error('Failed to finish restore follow-up', error);
          }
        }),
    );
  }

  private async assertCatalogOptions(tx: Transaction, rows: Row[]) {
    const idsOf = (tables: string[], column: string) =>
      rows.flatMap(({ tableName, data }) =>
        tables.includes(tableName) ? (asString(data[column]) ?? []) : [],
      );
    const itemIds = idsOf(
      ['catalog_item_add_on', 'catalog_item_combo_group'],
      'catalog_item_id',
    );
    const comboGroupIds = idsOf(
      ['catalog_item_combo_choice'],
      'catalog_item_combo_group_id',
    );
    if (!itemIds.length && !comboGroupIds.length) return;

    try {
      await assertRestoredOptions(tx, itemIds, comboGroupIds);
    } catch (error) {
      throw error instanceof HttpException
        ? conflictError('restoreCatalogOptionsInvalid')
        : error;
    }
  }

  private async assertCatalogMedia(tx: Transaction, rows: Row[]) {
    const media = rows.filter(({ tableName }) => tableName === 'catalog_media');
    const idsOf = (column: string) =>
      media.flatMap(({ data }) => asString(data[column]) ?? []);

    if (
      !(await isRestoredMediaValid(tx, {
        catalogItemIds: idsOf('catalog_item_id'),
        catalogModifierIds: idsOf('catalog_modifier_id'),
      }))
    )
      throw conflictError('restoreCatalogMediaInvalid');
  }

  private async relink(tx: Transaction, parent: Row, actor: Actor) {
    const { ingredient: ingredientIds = [] } = await relinkReferences(
      tx,
      parent,
    );
    if (!ingredientIds.length) return;

    const ingredients = await tx
      .select()
      .from(ingredient)
      .where(inArray(ingredient.id, ingredientIds));
    for (const row of ingredients)
      await this.ingredientPriceHistory.record(tx, row, actor.id);
  }

  private async menuOrganizationIds(
    root: Row,
    restored: Row[],
    organizationId: string | null,
  ): Promise<string[]> {
    if (
      MENU_TABLES.has(root.tableName) ||
      MENU_LABEL_TABLES.has(root.tableName)
    )
      return organizationId ? [organizationId] : [];
    if (root.tableName === 'promotion')
      return promotionOrganizationIds(this.db, [
        (root.data.applicable_organization_ids ??
          null) as Promotion['applicableOrganizationIds'],
      ]);

    const menuIds = restored.flatMap(({ tableName, data }) =>
      MENU_TABLES.has(tableName) && typeof data.menu_id === 'string'
        ? data.menu_id
        : [],
    );
    const catalogIds = (column: string) =>
      restored.flatMap(({ tableName, data }) =>
        tableName.startsWith('catalog_') ? (asString(data[column]) ?? []) : [],
      );
    const itemIds = catalogIds('catalog_item_id');
    const modifierGroupIds = catalogIds('catalog_modifier_group_id');
    const modifierIds = catalogIds('catalog_modifier_id');

    const organizations = menuIds.length
      ? await this.db
          .selectDistinct({ id: menu.organizationId })
          .from(menu)
          .where(inArray(menu.id, menuIds))
      : [];
    const listing =
      itemIds.length || modifierGroupIds.length || modifierIds.length
        ? await organizationIdsListing(this.db, {
            itemIds,
            modifierGroupIds,
            modifierIds,
          })
        : [];

    return [...new Set([...organizations.map(({ id }) => id), ...listing])];
  }

  private async storeDataUrlImages(rows: Row[]): Promise<Row[]> {
    const stored: Row[] = [];
    for (const row of rows) {
      const target = SWEPT_IMAGE_COLUMNS.find(
        ({ column }) => getTableName(column.table) === row.tableName,
      );
      const image = target ? row.data[target.column.name] : undefined;
      stored.push(
        target && typeof image === 'string' && isStorableImageDataUrl(image)
          ? {
              ...row,
              data: {
                ...row.data,
                [target.column.name]: await this.imageStorage.storeDataUrl(
                  target.kind,
                  image,
                ),
              },
            }
          : row,
      );
    }

    return stored;
  }

  private async loadBatch(batchId: number, scope?: RestoreScope) {
    const batch = await this.db
      .select()
      .from(deletedRecord)
      .where(eq(deletedRecord.batchId, batchId))
      .orderBy(asc(deletedRecord.id));

    const batchTables = new Set(batch.map(({ tableName }) => tableName));
    const root = batch.find(
      ({ tableName }) =>
        isRestorable(tableName) && !isPreDeletedChild(tableName, batchTables),
    );
    if (!root || root.deletedAt < retentionCutoff())
      throw notFoundError('batchNotFound');

    if (
      scope &&
      (await this.resolveOrganizationId(root)) !== scope.organizationId
    )
      throw notFoundError('batchNotFound');

    const { rows: revoked } = await this.db.execute<{ id: number }>(sql`
      SELECT d.id FROM deleted_record d
      WHERE d.batch_id = ${batchId} AND ${grantsRevokedPlatformAdmin('d')}
    `);
    const skipped = new Set(revoked.map(({ id }) => Number(id)));
    const restored = batch.filter(
      ({ id }) => id === root.id || !skipped.has(id),
    );

    if (
      scope &&
      restoreBlockedBy(
        [...new Set(restored.map(({ tableName }) => tableName))],
        scope,
        grantsOwner(restored),
      )
    )
      throw accessForbiddenError();
    if (skipped.has(root.id))
      throw conflictError('restoreRevokedPlatformAdmin');

    return { root, batch, restored };
  }

  async getScope(organizationId: string, role: string): Promise<RestoreScope> {
    const [row] = await this.db
      .select({ closedAt: organization.closedAt })
      .from(organization)
      .where(eq(organization.id, organizationId));

    return { organizationId, role, closed: !!row?.closedAt };
  }

  private toRestoreError(error: unknown) {
    const code = pgErrorCode(error);
    if (code === '23505') return conflictError('restoreConflict');
    if (code === '23503') return conflictError('restoreMissingReference');
    if (code === '23502' || code === '23514')
      return conflictError('restoreInvalid');

    return error;
  }

  private async restoreThroughService(
    root: Row,
    batch: Row[],
    admin: Actor,
    role: string,
    tx: Transaction,
  ) {
    const data = toCamelRow(root.tableName, root.data);
    const organizationId = asString(data.organizationId);
    if (!organizationId || !root.recordId) throw notFoundError('batchNotFound');

    const actor: AttendanceActor = {
      organizationId,
      userId: admin.id,
      role,
    };
    const removeRetained = async (tx: Transaction) => {
      await tx
        .delete(deletedRecord)
        .where(eq(deletedRecord.batchId, root.batchId));
    };
    const restored: RestoredRecord = {
      id: root.recordId,
      createdBy: asString(data.createdBy) ?? admin.id,
      finalize: removeRetained,
      tx,
    };

    switch (root.tableName) {
      case 'attendance_employee': {
        const userId = asString(data.userId) ?? '';
        const [current] = await tx
          .select({ id: attendanceEmployee.id })
          .from(attendanceEmployee)
          .where(
            and(
              eq(attendanceEmployee.organizationId, organizationId),
              eq(attendanceEmployee.userId, userId),
            ),
          );
        if (current) throw conflictError('restoreConflict');

        const toDay = (value: unknown) => {
          const text = asString(value);

          return text ? platformDateString(new Date(text)) : undefined;
        };

        await this.attendanceEmployees.saveEmployee(
          actor,
          {
            userId,
            jobTitle: asString(data.jobTitle) ?? undefined,
            birthDate: asString(data.birthDate) ?? '',
            taiwanStaySince: asString(data.taiwanStaySince) ?? undefined,
            legalStatus:
              ATTENDANCE_LEGAL_STATUSES.find(
                (status) => status === data.legalStatus,
              ) ?? 'national',
            studentVacations: asPeriods(data.studentVacations),
            workPermits: asPeriods(data.workPermits),
            pregnancyPeriods: asPeriods(data.pregnancyPeriods),
            nursingPeriods: asPeriods(data.nursingPeriods),
            childcareReductionPeriods: asPeriods(
              data.childcareReductionPeriods,
            ),
            indigenousHolidays: asStrings(data.indigenousHolidays),
            regularLeaveWeekday:
              asNumber(data.regularLeaveWeekday) ?? undefined,
            restDayWeekday: asNumber(data.restDayWeekday) ?? undefined,
            hiredAt: toDay(data.hiredAt) ?? '',
            terminatedAt: toDay(data.terminatedAt),
            terminationReason: ATTENDANCE_TERMINATION_REASONS.find(
              (reason) => reason === data.terminationReason,
            ),
            terminationNoticedAt: toDay(data.terminationNoticedAt),
          },
          {
            ...restored,
            finalize: async (tx) => {
              await this.insertRows(
                tx,
                batch.filter(
                  ({ tableName }) =>
                    tableName === 'attendance_availability' ||
                    tableName === 'attendance_availability_exception' ||
                    tableName === 'attendance_shift_draft',
                ),
              );
              await removeRetained(tx);
            },
          },
        );
        return;
      }
      case 'attendance_shift_type':
        await this.attendanceShiftTypes.createShiftType(
          actor,
          {
            name: asString(data.name) ?? '',
            startTime: asString(data.startTime) ?? '',
            endTime: asString(data.endTime) ?? '',
          },
          restored,
        );
        return;
      case 'attendance_leave_type':
        await this.attendanceLeaves.saveLeaveType(
          actor,
          {
            name: asString(data.name) ?? '',
            paidPercent: asNumber(data.paidPercent),
            requiresBalance: asBoolean(data.requiresBalance) ?? undefined,
            enabled: asBoolean(data.enabled) ?? true,
          },
          undefined,
          {
            ...restored,
            finalize: async (tx) => {
              await this.insertRows(
                tx,
                batch.filter(
                  ({ tableName }) => tableName === 'attendance_leave_balance',
                ),
              );
              await removeRetained(tx);
            },
          },
        );
        return;
      case 'attendance_leave_case':
        await this.attendanceLeaves.restoreLeaveCase(
          actor,
          {
            employeeId: asString(data.employeeId) ?? '',
            leaveTypeId: asString(data.leaveTypeId) ?? '',
            reference: asString(data.reference) ?? undefined,
            childId: asString(data.childId) ?? undefined,
            eventDate: asString(data.eventDate) ?? undefined,
            startsAt: asString(data.startsAt) ?? '',
            endsAt: asString(data.endsAt) ?? undefined,
            reason: asString(data.reason) ?? '',
            // 店家同意只放寬日期限制且不入庫；原案件能建立就代表日期當時合法，視為同意才不會擋下原本合法的案件
            earlyParentalAgreed: true,
            extensionAgreed: true,
          },
          restored,
        );
        return;
      case 'attendance_parental_child':
        await this.attendanceParental.createParentalChild(
          actor,
          {
            employeeId: asString(data.employeeId) ?? '',
            reference: asString(data.reference) ?? '',
            label: asString(data.label) ?? '',
            birthDate: asString(data.birthDate) ?? '',
          },
          restored,
        );
        return;
      case 'attendance_annual_leave_deferral':
        await this.attendanceLeaves.createAnnualLeaveDeferral(
          actor,
          {
            employeeId: asString(data.employeeId) ?? '',
            periodStart: asString(data.periodStart) ?? '',
            reason: asString(data.reason) ?? '',
          },
          restored,
        );
        return;
      case 'attendance_holiday_substitute':
        await this.attendanceLeaves.createHolidaySubstitute(
          actor,
          {
            employeeId: asString(data.employeeId) ?? '',
            holidayDate: asString(data.holidayDate) ?? '',
            shiftId: asString(data.shiftId) ?? '',
          },
          restored,
        );
        return;
      case 'payroll_earning_type':
        await this.payrollEarnings.createEarningType(
          actor,
          {
            name: asString(data.name) ?? '',
            category:
              PAYROLL_EARNING_CATEGORIES.find(
                (category) => category === data.category,
              ) ?? 'wage',
          },
          restored,
        );
        return;
    }
  }

  private async resolveOrganizationId({
    tableName,
    recordId,
    data,
  }: Row): Promise<string | null> {
    const { rows } = await this.db.execute<{ organization_id: string | null }>(
      sql`SELECT ${organizationIdOf(
        sql`${tableName}::text`,
        sql`${recordId}::text`,
        sql`${JSON.stringify(data)}::jsonb`,
      )} AS organization_id`,
    );

    return rows[0]?.organization_id ?? null;
  }

  private async writeRestoreAudit(
    root: Row,
    organizationId: string | null,
    actor: Actor,
  ) {
    if (!isRestorable(root.tableName)) return;

    const entry = AUDIT_TARGETS[root.tableName];
    const target = typeof entry === 'function' ? entry(root.data) : entry;
    const ownerColumn =
      target?.via?.ownerColumn ?? target?.membership?.ownerColumn;
    const resourceId = ownerColumn
      ? asString(root.data[ownerColumn])
      : root.recordId;
    if (!target || !resourceId) return;

    const changes = target.membership
      ? {
          member: {
            before: null,
            after: root.data[target.membership.memberColumn] ?? null,
          },
        }
      : diffAuditRows(
          undefined,
          toCamelRow(root.tableName, root.data),
          AUDIT_IGNORED_COLUMNS[target.via?.scope ?? target.resource],
        );
    const [labels, [changeLabels]] = await Promise.all([
      resolveAuditLabels(
        this.db,
        target.resource,
        new Map([[resourceId, undefined]]),
      ),
      resolveChangeLabels(this.db, [
        { scope: target.via?.scope ?? target.resource, changes },
      ]),
    ]);
    const label = labels.get(resourceId);

    await this.db.insert(auditLog).values({
      id: uuidv4(),
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      organizationId:
        root.tableName === 'organization' ? root.recordId : organizationId,
      resource: target.resource,
      resourceId,
      resourceLabel: label?.resourceLabel ?? getLabel(root.data),
      ancestorIds: label?.ancestorIds ?? [],
      action: ownerColumn ? 'update' : 'create',
      changes,
      changeLabels,
    });
  }

  private async insertRows(tx: Transaction, rows: Row[]) {
    if (!rows.length) return;

    const order = await this.getInsertOrder(tx, [
      ...new Set(rows.map(({ tableName }) => tableName)),
    ]);
    const [columns, setNullReferences] = await Promise.all([
      this.getInsertableColumns(tx, order),
      this.getSetNullReferences(tx, order),
    ]);

    for (const table of order) {
      for (const { data } of rows.filter(
        ({ tableName }) => tableName === table,
      )) {
        const restored = { ...data };
        // 留存之後才新增的欄位不在資料裡，要交給欄位預設值，否則 NOT NULL 欄位會被寫成 null
        const names = sql.join(
          (columns.get(table) ?? [])
            .filter((column) => Object.hasOwn(restored, column))
            .map((column) => sql.identifier(column)),
          sql`, `,
        );

        for (const {
          column,
          parentTable,
          parentColumn,
        } of setNullReferences.get(table) ?? []) {
          const value = restored[column];
          if (typeof value !== 'string') continue;

          const { rows: found } = await tx.execute(sql`
            SELECT 1 FROM ${sql.identifier(parentTable)}
            WHERE ${sql.identifier(parentColumn)} = ${value}
            LIMIT 1
          `);
          if (!found.length) restored[column] = null;
        }

        await tx.execute(sql`
          INSERT INTO ${sql.identifier(table)} (${names})
          SELECT ${names}
          FROM jsonb_populate_record(NULL::${sql.identifier(table)}, ${JSON.stringify(restored)}::jsonb)
        `);
      }
    }
  }

  async purgeExpired(): Promise<number> {
    const { rowCount } = await this.db
      .delete(deletedRecord)
      .where(lt(deletedRecord.deletedAt, retentionCutoff()));

    return rowCount ?? 0;
  }

  private async getInsertOrder(
    tx: Transaction,
    tables: string[],
  ): Promise<string[]> {
    const { rows: edges } = await tx.execute<{
      child: string;
      parent: string;
    }>(sql`
      SELECT child.relname AS child, parent.relname AS parent
      FROM pg_constraint c
      JOIN pg_class child ON child.oid = c.conrelid
      JOIN pg_class parent ON parent.oid = c.confrelid
      WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
    `);

    const pending = new Set(tables);
    const order: string[] = [];

    while (pending.size) {
      const ready = [...pending].filter(
        (table) =>
          !edges.some(
            ({ child, parent }) =>
              child === table && parent !== table && pending.has(parent),
          ),
      );
      const next = ready.length ? ready : [...pending];

      for (const table of next) {
        order.push(table);
        pending.delete(table);
      }
    }

    return order;
  }

  // ON DELETE SET NULL 的參照目標已不存在時寫回 null，與資料從未被刪時外鍵會做的事相同
  private async getSetNullReferences(
    tx: Transaction,
    tables: string[],
  ): Promise<
    Map<string, { column: string; parentTable: string; parentColumn: string }[]>
  > {
    const { rows } = await tx.execute<{
      table_name: string;
      column_name: string;
      parent_table: string;
      parent_column: string;
    }>(sql`
      SELECT
        child.relname AS table_name,
        a.attname AS column_name,
        parent.relname AS parent_table,
        pa.attname AS parent_column
      FROM pg_constraint c
      JOIN pg_class child ON child.oid = c.conrelid
      JOIN pg_class parent ON parent.oid = c.confrelid
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = c.confkey[1]
      WHERE c.contype = 'f'
        AND c.confdeltype = 'n'
        AND cardinality(c.conkey) = 1
        AND c.connamespace = 'public'::regnamespace
        AND child.relname IN (${sql.join(
          tables.map((table) => sql`${table}`),
          sql`, `,
        )})
    `);

    const references = new Map<
      string,
      { column: string; parentTable: string; parentColumn: string }[]
    >();
    for (const { table_name, column_name, parent_table, parent_column } of rows)
      references.set(table_name, [
        ...(references.get(table_name) ?? []),
        {
          column: column_name,
          parentTable: parent_table,
          parentColumn: parent_column,
        },
      ]);

    return references;
  }

  private async getInsertableColumns(
    tx: Transaction,
    tables: string[],
  ): Promise<Map<string, string[]>> {
    const { rows } = await tx.execute<{
      table_name: string;
      column_name: string;
    }>(sql`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND is_generated = 'NEVER'
        AND table_name IN (${sql.join(
          tables.map((table) => sql`${table}`),
          sql`, `,
        )})
      ORDER BY ordinal_position
    `);

    const columns = new Map<string, string[]>();
    for (const { table_name, column_name } of rows)
      columns.set(table_name, [
        ...(columns.get(table_name) ?? []),
        column_name,
      ]);

    return columns;
  }
}
