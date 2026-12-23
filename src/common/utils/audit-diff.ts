import type { AuditChanges } from '../../db/schema/audit.js';

export type AuditRow = Record<string, unknown>;

const IGNORED_COLUMNS = new Set([
  'id',
  'idempotencyKey',
  'organizationId',
  'createdAt',
  'updatedAt',
]);

export const diffAuditRows = (
  before: AuditRow | undefined,
  after: AuditRow | undefined,
  ignoredColumns: string[] = [],
  identityColumns: string[] = [],
): AuditChanges => {
  const keys = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  const changes: AuditChanges = {};

  for (const key of keys) {
    if (IGNORED_COLUMNS.has(key) || ignoredColumns.includes(key)) continue;

    const previous = before?.[key] ?? null;
    const next = after?.[key] ?? null;
    if (JSON.stringify(previous) === JSON.stringify(next)) continue;

    changes[key] = { before: previous, after: next };
  }

  if (before && after && Object.keys(changes).length)
    for (const key of identityColumns)
      if (!(key in changes) && after[key] != null)
        changes[key] = { after: after[key] };

  return changes;
};
