import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  arrayContains,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import {
  buildFilterCondition,
  buildLocalizedTextFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import { isAuthorized, type PermissionRequest } from '../auth/permissions.js';
import {
  auditResourceEnum,
  type AuditChangeLabels,
  type AuditResource,
} from '../db/schema/audit.js';
import type { organizationInvoiceSetting } from '../db/schema/ecpay-merchants.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  attendanceChangeName,
  attendanceEmployeeId,
  attendanceResourceName,
  isLabeledField,
  LABELED_FIELDS,
  type LabeledField,
  readableAttendanceActions,
  toAuditLogChanges,
} from './attendance-audit-entries.js';
import {
  AUDIT_LOG_DATE_FILTER_FIELDS,
  AUDIT_LOG_ENUM_FILTER_FIELDS,
  AUDIT_LOG_STRING_FILTER_FIELDS,
  PLATFORM_ORGANIZATION_ID,
  type AuditLogPaginationQueryDto,
} from './dto/audit-log-pagination-query.dto.js';
import type { AuditLogResponseDto } from './dto/audit-log-response.dto.js';

type AuditLogRow = Omit<AuditLogResponseDto, 'createdAt' | 'changes'> & {
  changes: Record<string, unknown>;
  createdAt: string;
  source: 'audit' | 'attendance';
  targetEmployeeName: string | null;
  targetResourceName: string | null;
};

const entry = (column: string) => sql.raw(`entry.${column}`);

const AUDIT_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  actorName: 'last',
  actorEmail: 'last',
};

const isAuditResource = (
  resource: string,
): resource is (typeof auditResourceEnum.enumValues)[number] =>
  auditResourceEnum.enumValues.some((value) => value === resource);

const AUDIT_LOG_READ_PERMISSIONS: Record<
  AuditResource,
  PermissionRequest | null
> = {
  announcement: { announcement: ['read'] },
  banner: null,
  cashDevice: null,
  catalogItem: null,
  catalogItemAddOn: null,
  catalogItemComboGroup: null,
  catalogItemModifierGroup: null,
  catalogModifier: null,
  catalogModifierGroup: null,
  catalogSection: null,
  checklistTemplate: null,
  coupon: null,
  customerRewardSetting: { customerReward: ['read'] },
  diningRules: null,
  equipment: null,
  equipmentMaintenanceLog: null,
  equipmentMaintenanceTask: null,
  ingredient: null,
  ingredientIncident: null,
  invitation: null,
  emailCampaign: null,
  invoice: null,
  kitchenStation: null,
  member: null,
  menu: null,
  menuItem: null,
  menuItemAddOn: null,
  menuItemModifierGroup: null,
  menuSection: null,
  modifier: null,
  modifierGroup: null,
  operatingCost: { operatingCost: ['read'] },
  order: null,
  orderReview: null,
  organization: null,
  partner: null,
  partnerCommissionPlan: null,
  pointSetting: null,
  pointTransaction: null,
  prepaidPlan: null,
  promotion: null,
  purchaseOrder: null,
  recipe: null,
  referralSetting: null,
  reservation: null,
  storePhoto: null,
  supplier: null,
  supplierBill: null,
  tablet: { tablet: ['read'] },
  team: null,
  user: null,
  userCoupon: null,
  waitlistTicket: null,
};

const AUDIT_LOG_FIELD_READ_PERMISSIONS: Partial<
  Record<AuditResource, { fields: string[]; permission: PermissionRequest }>
> = {
  organization: {
    fields: [
      'taxId',
      'taxSuspendedFrom',
      'taxResumedOn',
      'taxDeregisteredOn',
    ] satisfies (keyof typeof organizationInvoiceSetting.$inferSelect)[],
    permission: { taxRegistration: ['read'] },
  },
};

const unreadableAuditFields = (role: string) =>
  Object.entries(AUDIT_LOG_FIELD_READ_PERMISSIONS).flatMap(
    ([resource, { fields, permission }]) =>
      isAuthorized(role, permission) ? [] : [{ resource, fields }],
  );

const unreadableAuditResources = (role: string) =>
  Object.entries(AUDIT_LOG_READ_PERMISSIONS).flatMap(
    ([resource, permission]) =>
      permission && !isAuthorized(role, permission) ? [resource] : [],
  );

const organizationCondition = (
  operator: string,
  value: string | undefined,
): SQL | undefined => {
  const column = entry('"organizationId"');
  const matches = (ids: string[]) => {
    const storeIds = ids.filter((id) => id !== PLATFORM_ORGANIZATION_ID);
    return or(
      ids.includes(PLATFORM_ORGANIZATION_ID) ? isNull(column) : undefined,
      storeIds.length ? inArray(column, storeIds) : undefined,
    );
  };

  if (!value) return undefined;

  switch (operator) {
    case 'is':
      return matches([value]);
    case 'not':
      return value === PLATFORM_ORGANIZATION_ID
        ? isNotNull(column)
        : sql`${column} IS DISTINCT FROM ${value}`;
    case 'isAnyOf':
      return matches(value.split(',').filter(Boolean));
  }
};

const targetEmployeeName = sql`
  CASE WHEN entry.source = 'attendance' THEN (
    SELECT u.name FROM attendance_employee e
    JOIN "user" u ON u.id = e.user_id
    WHERE e.id = COALESCE(
      ${attendanceEmployeeId(entry('resource'), entry('"resourceId"'))},
      entry.changes ->> 'employeeId',
      entry.changes -> 'after' ->> 'employeeId'
    )
  ) END`;

const targetResourceName = sql`
  CASE WHEN entry.source = 'attendance' THEN ${attendanceResourceName(entry('resource'), entry('"resourceId"'))} END`;

const targetChangeName = sql`
  CASE WHEN entry.source = 'attendance' THEN ${attendanceChangeName(entry('changes'))} END`;

@Injectable()
export class AuditService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  listForOrganization(
    organizationId: string,
    role: string,
    query: AuditLogPaginationQueryDto = {},
  ): Promise<{ data: AuditLogResponseDto[]; total: number }> {
    return this.list(query, { organizationId, role });
  }

  listAll(
    query: AuditLogPaginationQueryDto = {},
  ): Promise<{ data: AuditLogResponseDto[]; total: number }> {
    return this.list(query);
  }

  private async list(
    query: AuditLogPaginationQueryDto,
    scope?: { organizationId: string; role: string },
  ): Promise<{ data: AuditLogResponseDto[]; total: number }> {
    const {
      limit = 10,
      offset = 0,
      actorId,
      ancestorId,
      includeDescendants,
      resource,
      resourceId,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'desc',
    } = query;

    const label = entry('"resourceLabel"');
    const resourceLabel = sql`CASE jsonb_typeof(${label}) WHEN 'object' THEN ${label} WHEN 'string' THEN jsonb_build_object('', ${label}) END`;

    const fieldMap: Record<string, SQL> = {
      actorName: entry('"actorName"'),
      actorEmail: entry('"actorEmail"'),
      resourceId: entry('"resourceId"'),
      resource: entry('resource'),
      action: entry('action'),
      createdAt: entry('created_at'),
    };

    const descendantOf =
      includeDescendants && resourceId ? resourceId : undefined;
    const ownEntries = and(
      resource ? sql`${fieldMap.resource} = ${resource}` : undefined,
      resourceId ? sql`${fieldMap.resourceId} = ${resourceId}` : undefined,
    );

    const where = and(
      descendantOf
        ? or(
            ownEntries,
            arrayContains(
              entry('"ancestorIds"'),
              sql`ARRAY[${descendantOf}]::text[]`,
            ),
          )
        : ownEntries,
      actorId ? sql`${entry('"actorId"')} = ${actorId}` : undefined,
      ancestorId
        ? arrayContains(
            entry('"ancestorIds"'),
            sql`ARRAY[${ancestorId}]::text[]`,
          )
        : undefined,
      filterField === 'organizationId' && filterOperator
        ? organizationCondition(filterOperator, filterValue)
        : filterField && filterOperator
          ? buildFilterCondition(
              filterField,
              filterOperator,
              filterValue,
              fieldMap,
              AUDIT_LOG_STRING_FILTER_FIELDS,
              AUDIT_LOG_DATE_FILTER_FIELDS,
              AUDIT_LOG_ENUM_FILTER_FIELDS,
            )
          : undefined,
      buildQuickFilterCondition({
        customConditions: {
          organizationId: (value) => organizationCondition('isAnyOf', value),
        },
        enumFields: AUDIT_LOG_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) => [
          ilike(fieldMap.actorName, `%${escapeLike(value)}%`),
          ilike(fieldMap.actorEmail, `%${escapeLike(value)}%`),
          ilike(fieldMap.resourceId, `%${escapeLike(value)}%`),
          ilike(localTimeText(fieldMap.createdAt), `%${escapeLike(value)}%`),
          buildLocalizedTextFilterCondition(resourceLabel, 'contains', value),
          ilike(targetEmployeeName, `%${escapeLike(value)}%`),
          ilike(targetResourceName, `%${escapeLike(value)}%`),
          ilike(targetChangeName, `%${escapeLike(value)}%`),
        ],
      }),
    );

    const newestFirst = sql`${fieldMap.createdAt} DESC, ${entry('source')}, ${entry('id')}`;
    const sortMap: Record<string, SQL> = {
      ...fieldMap,
      organizationId: sql`(SELECT o.name FROM organization o WHERE o.id = ${entry('"organizationId"')})`,
    };
    const orderBy = sortBy
      ? sql`${orderByDirection(sortMap[sortBy], sortDirection, AUDIT_SORT_NULLS[sortBy])}, ${newestFirst}`
      : newestFirst;

    const filtered = sql`FROM (${this.entries(scope, resource, descendantOf)}) entry ${where ? sql`WHERE ${where}` : sql``}`;

    const [{ rows }, { rows: totals }] = await Promise.all([
      this.db.execute<AuditLogRow>(sql`
        SELECT
          entry.source,
          entry.id,
          entry."actorId",
          entry."actorName",
          entry."actorEmail",
          entry."organizationId",
          entry.resource,
          entry."resourceId",
          entry."resourceLabel",
          entry."ancestorIds",
          entry.action,
          entry.changes,
          entry."changeLabels",
          ${fieldMap.createdAt} AT TIME ZONE 'UTC' AS "createdAt",
          ${targetEmployeeName} AS "targetEmployeeName",
          ${targetResourceName} AS "targetResourceName"
        FROM (
          SELECT entry.* ${filtered}
          ORDER BY ${orderBy}
          LIMIT ${limit} OFFSET ${offset}
        ) entry
        ORDER BY ${orderBy}
      `),
      this.db.execute<{ total: number }>(
        sql`SELECT count(*)::int AS total ${filtered}`,
      ),
    ]);

    const attendanceLogs = new Set<AuditLogResponseDto>();
    const logs = rows.map(
      ({
        source,
        targetEmployeeName,
        targetResourceName,
        createdAt,
        ...row
      }): AuditLogResponseDto => {
        if (source === 'audit')
          return {
            ...row,
            changes: row.changes as AuditLogResponseDto['changes'],
            createdAt: new Date(createdAt),
          };

        const changes = toAuditLogChanges(row.action, row.changes);
        const name = changes.name?.after ?? changes.name?.before;
        const log = {
          ...row,
          changes,
          createdAt: new Date(createdAt),
          resourceLabel:
            targetEmployeeName ??
            (typeof name === 'string' ? name : targetResourceName),
        };
        attendanceLogs.add(log);
        return log;
      },
    );

    const labels = await this.changeLabels(
      [...attendanceLogs].map(({ changes }) => changes),
    );

    for (const log of attendanceLogs)
      log.changeLabels = Object.fromEntries(
        Object.entries(log.changes).flatMap(([field, { before, after }]) => {
          const ids = Object.entries(labels[field] ?? {}).filter(
            ([id]) => id === before || id === after,
          );
          return ids.length ? [[field, Object.fromEntries(ids)]] : [];
        }),
      );

    return { data: logs, total: totals[0]?.total ?? 0 };
  }

  private entries(
    scope?: { organizationId: string; role: string },
    resource?: string,
    descendantOf?: string,
  ): SQL {
    const unreadable = scope ? unreadableAuditResources(scope.role) : [];
    const unreadableFields = scope ? unreadableAuditFields(scope.role) : [];
    const auditLogConditions = and(
      scope ? sql`a.organization_id = ${scope.organizationId}` : undefined,
      unreadable.length
        ? sql`a.resource::text NOT IN (${sql.join(
            unreadable.map((value) => sql`${value}`),
            sql`, `,
          )})`
        : undefined,
      ...unreadableFields.map(
        ({ resource, fields }) =>
          sql`NOT (a.resource = ${resource} AND a.changes ?| ARRAY[${sql.join(
            fields.map((field) => sql`${field}`),
            sql`, `,
          )}]::text[])`,
      ),
      resource
        ? or(
            isAuditResource(resource)
              ? and(
                  sql`a.resource = ${resource}`,
                  descendantOf
                    ? sql`a.resource_id = ${descendantOf}`
                    : undefined,
                )
              : sql`false`,
            descendantOf
              ? sql`a.ancestor_ids @> ARRAY[${descendantOf}]::text[]`
              : undefined,
          )
        : undefined,
    );
    const auditLogs = sql`
      SELECT
        'audit' AS source,
        a.id,
        a.actor_id AS "actorId",
        a.actor_name AS "actorName",
        a.actor_email AS "actorEmail",
        a.organization_id AS "organizationId",
        a.resource::text AS resource,
        a.resource_id AS "resourceId",
        a.resource_label AS "resourceLabel",
        a.ancestor_ids AS "ancestorIds",
        a.action::text AS action,
        a.changes,
        a.change_labels AS "changeLabels",
        a.created_at
      FROM audit_log a
      ${auditLogConditions ? sql`WHERE ${auditLogConditions}` : sql``}
    `;

    const readable = readableAttendanceActions(scope?.role);
    if (!readable.length) return auditLogs;

    return sql`
      ${auditLogs}
      UNION ALL
      SELECT
        'attendance',
        aa.id,
        aa.actor_id,
        actor.name,
        actor.email,
        aa.organization_id,
        kind.resource,
        aa.resource_id,
        NULL::jsonb,
        NULL::text[],
        kind.action,
        aa.changes,
        NULL::jsonb,
        aa.created_at AT TIME ZONE 'UTC'
      FROM attendance_audit aa
      JOIN (VALUES ${sql.join(
        readable.map(
          ([source, { resource, action }]) =>
            sql`(${source}, ${resource}, ${action})`,
        ),
        sql`, `,
      )}) AS kind (source, resource, action) ON kind.source = aa.action
      LEFT JOIN "user" actor ON actor.id = aa.actor_id
      ${scope ? sql`WHERE aa.organization_id = ${scope.organizationId}` : sql``}
    `;
  }

  private async changeLabels(
    changes: AuditLogResponseDto['changes'][],
  ): Promise<AuditChangeLabels> {
    const ids = new Map<LabeledField, Set<string>>();
    for (const entries of changes)
      for (const [field, change] of Object.entries(entries)) {
        if (!isLabeledField(field)) continue;
        for (const value of [change.before, change.after])
          if (typeof value === 'string')
            ids.set(field, (ids.get(field) ?? new Set()).add(value));
      }
    if (!ids.size) return {};

    const { rows } = await this.db.execute<{
      field: string;
      id: string;
      label: string;
    }>(
      sql.join(
        [...ids].map(
          ([field, values]) => sql`
            (SELECT ${field} AS field, source.id, source.label
            FROM (${LABELED_FIELDS[field]}) source
            WHERE source.id IN (${sql.join(
              [...values].map((value) => sql`${value}`),
              sql`, `,
            )}))`,
        ),
        sql` UNION ALL `,
      ),
    );

    const labels: AuditChangeLabels = {};
    for (const { field, id, label } of rows) (labels[field] ??= {})[id] = label;
    return labels;
  }
}
