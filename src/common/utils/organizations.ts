import { NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm';

import {
  organization,
  type Organization,
  organizationSpecialHours,
} from '../../db/schema/organizations.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { platformDateString } from '../constants/timezone.js';
import { currentI18n } from './i18n-literal-args.js';

export const organizationNotFoundError = () =>
  new NotFoundException({
    error: 'Not Found',
    code: 'organizationNotFound',
    message:
      currentI18n()?.t('common.exceptions.organizationNotFound') ??
      'organizationNotFound',
  });

const getOrganizationBySlug = async (
  db: DrizzleDB,
  slug: string,
): Promise<{ id: string; currency: string }> => {
  const row = await db.query.organization.findFirst({
    where: eq(organization.slug, slug),
    columns: { id: true, currency: true },
  });
  if (!row) throw organizationNotFoundError();

  return row;
};

export const getOrganizationIdBySlug = async (
  db: DrizzleDB,
  slug: string,
): Promise<string> => (await getOrganizationBySlug(db, slug)).id;

export const getOrganizationCurrency = async (
  db: DrizzleDB,
  organizationId: string,
): Promise<string> => {
  const row = await db.query.organization.findFirst({
    where: eq(organization.id, organizationId),
    columns: { currency: true },
  });
  if (!row) throw organizationNotFoundError();

  return row.currency;
};

// null 或空陣列 = 全部門市
export const findOrganizationCurrencies = async (
  db: Pick<DrizzleDB, 'selectDistinct'>,
  organizationIds: string[] | null | undefined,
): Promise<string[]> => {
  const rows = await db
    .selectDistinct({ currency: organization.currency })
    .from(organization)
    .where(
      organizationIds?.length
        ? inArray(organization.id, organizationIds)
        : undefined,
    );

  return rows.map(({ currency }) => currency);
};

/** 同一間門市的桌位、訂位與停業要排隊處理，回傳鎖定後的最新設定 */
export const lockOrganization = async (
  tx: Pick<DrizzleDB, 'select'>,
  organizationId: string,
): Promise<
  Pick<Organization, 'closedAt' | 'comingSoon' | 'openingDate' | 'openingHours'>
> => {
  const [locked] = await tx
    .select({
      closedAt: organization.closedAt,
      comingSoon: organization.comingSoon,
      openingDate: organization.openingDate,
      openingHours: organization.openingHours,
    })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for('no key update');
  if (!locked) throw organizationNotFoundError();

  return locked;
};

export const overlappingSpecialHours = (from: Date, through: Date) =>
  and(
    lte(organizationSpecialHours.validFrom, platformDateString(through)),
    gte(organizationSpecialHours.validThrough, platformDateString(from)),
  );

const specialHoursColumns = {
  id: true,
  note: true,
  openingHours: true,
  validFrom: true,
  validThrough: true,
} as const;

export const findSpecialHours = (
  db: Pick<DrizzleDB, 'query'>,
  organizationId: string,
  from: Date,
  through: Date,
) =>
  db.query.organizationSpecialHours.findMany({
    where: and(
      eq(organizationSpecialHours.organizationId, organizationId),
      overlappingSpecialHours(from, through),
    ),
    columns: specialHoursColumns,
    orderBy: asc(organizationSpecialHours.validFrom),
  });

export const findSpecialHoursByOrganization = async (
  db: DrizzleDB,
  organizationIds: string[],
  from: Date,
  through: Date,
) => {
  const rows = await db.query.organizationSpecialHours.findMany({
    where: and(
      inArray(organizationSpecialHours.organizationId, organizationIds),
      overlappingSpecialHours(from, through),
    ),
    columns: { ...specialHoursColumns, organizationId: true },
    orderBy: asc(organizationSpecialHours.validFrom),
  });

  const byOrganization = new Map<
    string,
    Omit<(typeof rows)[number], 'organizationId'>[]
  >();
  for (const { organizationId, ...specialHours } of rows) {
    const list = byOrganization.get(organizationId);
    if (list) list.push(specialHours);
    else byOrganization.set(organizationId, [specialHours]);
  }

  return byOrganization;
};
