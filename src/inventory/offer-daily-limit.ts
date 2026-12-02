import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import {
  DAY_MS,
  platformDateString,
  platformDayNumber,
} from '../common/constants/timezone.js';
import {
  openingCalendar,
  type OpeningCalendar,
} from '../common/utils/opening-hours.js';
import { overlappingSpecialHours } from '../common/utils/organizations.js';
import {
  menu,
  menuItem,
  offer,
  type EligibleQuantity,
  type Offer,
  type QuantitativeValue,
} from '../db/schema/menus.js';
import {
  organization,
  organizationSpecialHours,
} from '../db/schema/organizations.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { badRequestError } from '../menus/menu-errors.js';

type Tx = Pick<DrizzleDB, 'select' | 'update'>;

export interface BusinessDay {
  of: (time: number) => string;
  startOf: (time: number) => Date;
}

export const businessDayOf = (calendar: OpeningCalendar): BusinessDay => {
  const dayNumberAt = (time: number) => {
    const today = platformDayNumber(time);

    return (
      [today + 1, today].find(
        (dayNumber) => calendar.businessDayStart(dayNumber) <= time,
      ) ?? today - 1
    );
  };

  return {
    of: (time) => platformDateString(new Date(dayNumberAt(time) * DAY_MS)),
    startOf: (time) => new Date(calendar.businessDayStart(dayNumberAt(time))),
  };
};

export const loadOpeningCalendar = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  from: number,
  through = from,
): Promise<OpeningCalendar> => {
  const [found] = await db
    .select({ openingHours: organization.openingHours })
    .from(organization)
    .where(eq(organization.id, organizationId));
  const specials = await db
    .select({
      openingHours: organizationSpecialHours.openingHours,
      validFrom: organizationSpecialHours.validFrom,
      validThrough: organizationSpecialHours.validThrough,
    })
    .from(organizationSpecialHours)
    .where(
      and(
        eq(organizationSpecialHours.organizationId, organizationId),
        overlappingSpecialHours(
          new Date(from - 2 * DAY_MS),
          new Date(through + 2 * DAY_MS),
        ),
      ),
    )
    .orderBy(asc(organizationSpecialHours.validFrom));

  return openingCalendar(found?.openingHours ?? null, specials);
};

export const loadBusinessDay = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  from: number,
  through = from,
): Promise<BusinessDay> =>
  businessDayOf(await loadOpeningCalendar(db, organizationId, from, through));

const dueOffers = (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  today: string,
) =>
  db
    .select({ id: offer.id })
    .from(offer)
    .innerJoin(menuItem, eq(menuItem.id, offer.menuItemId))
    .innerJoin(menu, eq(menu.id, menuItem.menuId))
    .where(
      and(
        eq(menu.organizationId, organizationId),
        isNotNull(offer.dailyLimit),
        or(isNull(offer.dailyLimitResetOn), lt(offer.dailyLimitResetOn, today)),
      ),
    );

export const hasDueDailyLimits = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  today: string,
): Promise<boolean> =>
  (await dueOffers(db, organizationId, today).limit(1)).length > 0;

export const resetDailyLimits = async (
  tx: Tx,
  organizationId: string,
  today: string,
): Promise<boolean> => {
  const due = await dueOffers(tx, organizationId, today)
    .orderBy(asc(offer.id))
    .for('update', { of: offer });
  if (!due.length) return false;

  await tx
    .update(offer)
    .set({
      inventoryLevel: sql`coalesce(${offer.inventoryLevel}, '{}'::jsonb) || jsonb_build_object('value', ${offer.dailyLimit})`,
      dailyLimitResetOn: today,
      updatedAt: new Date(),
    })
    .where(
      inArray(
        offer.id,
        due.map(({ id }) => id),
      ),
    );

  return true;
};

export const dailyLimitChanges = async (
  tx: Tx,
  organizationId: string,
  offerId: string | undefined,
  {
    dailyLimit,
    eligibleQuantity,
    inventoryLevel,
  }: {
    dailyLimit?: number | null;
    eligibleQuantity?: EligibleQuantity | null;
    inventoryLevel?: QuantitativeValue | null;
  },
): Promise<
  Partial<Pick<Offer, 'dailyLimit' | 'dailyLimitResetOn' | 'inventoryLevel'>>
> => {
  if (dailyLimit === undefined && eligibleQuantity === undefined) return {};

  const [current] = offerId
    ? await tx
        .select({
          dailyLimit: offer.dailyLimit,
          eligibleQuantity: offer.eligibleQuantity,
          inventoryLevel: offer.inventoryLevel,
        })
        .from(offer)
        .where(eq(offer.id, offerId))
        .for('update')
    : [];
  const nextDailyLimit =
    dailyLimit === undefined ? (current?.dailyLimit ?? null) : dailyLimit;
  const maxValue = (
    eligibleQuantity === undefined
      ? current?.eligibleQuantity
      : eligibleQuantity
  )?.maxValue;
  if (
    maxValue !== undefined &&
    (nextDailyLimit === null || maxValue > nextDailyLimit)
  )
    throw badRequestError('eligibleQuantityExceedsDailyLimit');
  if (dailyLimit === undefined || dailyLimit === (current?.dailyLimit ?? null))
    return {};
  if (dailyLimit === null) return { dailyLimit, dailyLimitResetOn: null };

  const now = Date.now();
  const businessDay = await loadBusinessDay(tx, organizationId, now);
  const [{ sold }] = offerId
    ? await tx
        .select({
          sold: sql<number>`coalesce(sum((${order.heldOfferStock} ->> ${offerId})::numeric), 0)::float8`,
        })
        .from(order)
        .where(
          and(
            eq(order.sellerId, organizationId),
            gte(order.createdAt, businessDay.startOf(now)),
          ),
        )
    : [{ sold: 0 }];

  return {
    dailyLimit,
    dailyLimitResetOn: businessDay.of(now),
    inventoryLevel: {
      ...(inventoryLevel === undefined
        ? current?.inventoryLevel
        : inventoryLevel),
      value: Math.max(0, dailyLimit - sold),
    },
  };
};
