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
  PLATFORM_UTC_OFFSET_MS,
  platformDateString,
  platformDayNumber,
} from '../common/constants/timezone.js';
import {
  DEFAULT_BUSINESS_DAY_START_MINUTES,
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

interface BusinessDay {
  of: (time: number) => string;
  startOf: (time: number) => Date;
}

const businessDayNumberAt = (calendar: OpeningCalendar, time: number) => {
  const today = platformDayNumber(time);

  return (
    [today + 1, today].find(
      (dayNumber) => calendar.businessDayStart(dayNumber) <= time,
    ) ?? today - 1
  );
};

export const businessDayOf = (calendar: OpeningCalendar): BusinessDay => {
  const dayNumberAt = (time: number) => businessDayNumberAt(calendar, time);

  return {
    of: (time) => platformDateString(new Date(dayNumberAt(time) * DAY_MS)),
    startOf: (time) => new Date(calendar.businessDayStart(dayNumberAt(time))),
  };
};

const QUIET_HOUR_WINDOW_DAYS = 90;
const QUIET_HOUR_MIN_DAYS = 28;
const HOUR_MS = 60 * 60 * 1000;
const HOURS_FROM_DEFAULT = Array.from(
  { length: 24 },
  (_, offset) => (DEFAULT_BUSINESS_DAY_START_MINUTES / 60 + offset) % 24,
);

export const weekStartOf = (dayNumber: number): number =>
  dayNumber - ((((dayNumber + 3) % 7) + 7) % 7);

const dayStart = (dayNumber: number) =>
  dayNumber * DAY_MS - PLATFORM_UTC_OFFSET_MS;

export interface HourlyOrders {
  hour: number;
  orders: number;
}

export const quietestHourStartMinutes = (
  hourlyOrders: HourlyOrders[],
  weekStart: number,
  isOpenAt: (time: number) => boolean,
): number | null => {
  const from = weekStart - QUIET_HOUR_WINDOW_DAYS;
  const inWindow = hourlyOrders.filter(({ hour }) => {
    const day = Math.floor(hour / 24);
    return from <= day && day < weekStart;
  });
  const firstDay = Math.min(
    ...inWindow.map(({ hour }) => Math.floor(hour / 24)),
  );
  const openAt = (hour: number) =>
    isOpenAt(dayStart(0) + (hour + 0.5) * HOUR_MS);
  const days = Array.from(
    { length: Math.max(0, weekStart - Math.max(from, firstDay)) },
    (_, index) => Math.max(from, firstDay) + index,
  );
  const openDays = days.filter((day) =>
    HOURS_FROM_DEFAULT.some((hour) => openAt(day * 24 + hour)),
  );
  if (openDays.length < QUIET_HOUR_MIN_DAYS) return null;

  const ordersByHour = new Map(
    inWindow.map(({ hour, orders }) => [hour, orders]),
  );
  let quietest: { average: number; hour: number } | null = null;
  for (const hour of HOURS_FROM_DEFAULT) {
    const openHours = openDays
      .map((day) => day * 24 + hour)
      .filter((at) => openAt(at));
    if (!openHours.length) continue;

    const average =
      openHours.reduce((total, at) => total + (ordersByHour.get(at) ?? 0), 0) /
      openHours.length;
    if (!quietest || average < quietest.average) quietest = { average, hour };
  }

  return quietest && quietest.hour * 60;
};

const loadHourlyOrders = (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string | null,
  fromDay: number,
  throughDay: number,
): Promise<HourlyOrders[]> => {
  const hour = sql<number>`floor((extract(epoch from ${order.createdAt}) + ${sql.raw(String(PLATFORM_UTC_OFFSET_MS / 1000))}) / ${sql.raw(String(HOUR_MS / 1000))})::int`;

  return db
    .select({ hour, orders: sql<number>`count(*)::int` })
    .from(order)
    .where(
      and(
        organizationId === null
          ? undefined
          : eq(order.sellerId, organizationId),
        gte(order.createdAt, new Date(dayStart(fromDay))),
        lt(order.createdAt, new Date(dayStart(throughDay))),
      ),
    )
    .groupBy(hour);
};

export const BUSINESS_DAY_BASES = [
  'closingGap',
  'storeOrders',
  'brandOrders',
  'default',
] as const;

export type BusinessDayBasis = (typeof BUSINESS_DAY_BASES)[number];

interface QuietStart {
  basis: Exclude<BusinessDayBasis, 'closingGap'>;
  minutes: number;
}

const quietStartCache = new Map<string, QuietStart>();
const QUIET_START_CACHE_LIMIT = 10_000;

const loadQuietStartMinutes = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  openingHours: string | null,
  weekStarts: number[],
): Promise<Map<number, QuietStart>> => {
  const result = new Map<number, QuietStart>();
  const missing = weekStarts.filter((weekStart) => {
    const cached = quietStartCache.get(`${organizationId}:${weekStart}`);
    if (cached !== undefined) result.set(weekStart, cached);
    return cached === undefined;
  });
  if (!missing.length) return result;

  const fromDay = Math.min(...missing) - QUIET_HOUR_WINDOW_DAYS;
  const throughDay = Math.max(...missing);
  const [storeOrders, specials] = await Promise.all([
    loadHourlyOrders(db, organizationId, fromDay, throughDay),
    loadSpecialHours(
      db,
      organizationId,
      dayStart(fromDay),
      dayStart(throughDay),
    ),
  ]);
  const calendar = openingCalendar(openingHours, specials);
  let brandOrders: HourlyOrders[] | undefined;

  for (const weekStart of missing) {
    const storeMinutes = quietestHourStartMinutes(
      storeOrders,
      weekStart,
      (time) => calendar.isOpenAt(new Date(time)),
    );
    let quietStart: QuietStart;
    if (storeMinutes === null) {
      brandOrders ??= await loadHourlyOrders(db, null, fromDay, throughDay);
      const brandMinutes = quietestHourStartMinutes(
        brandOrders,
        weekStart,
        () => true,
      );
      quietStart =
        brandMinutes === null
          ? { basis: 'default', minutes: DEFAULT_BUSINESS_DAY_START_MINUTES }
          : { basis: 'brandOrders', minutes: brandMinutes };
    } else quietStart = { basis: 'storeOrders', minutes: storeMinutes };
    result.set(weekStart, quietStart);

    if (quietStartCache.size >= QUIET_START_CACHE_LIMIT)
      quietStartCache.clear();
    quietStartCache.set(`${organizationId}:${weekStart}`, quietStart);
  }

  return result;
};

const loadSpecialHours = (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  from: number,
  through: number,
) =>
  db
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

const loadCalendarWithQuietStarts = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  from: number,
  through: number,
): Promise<{
  calendar: OpeningCalendar;
  quietStarts: Map<number, QuietStart>;
}> => {
  const [found] = await db
    .select({ openingHours: organization.openingHours })
    .from(organization)
    .where(eq(organization.id, organizationId));
  const openingHours = found?.openingHours ?? null;
  const specials = await loadSpecialHours(db, organizationId, from, through);
  const calendar = openingCalendar(openingHours, specials);

  const firstDay = platformDayNumber(from) - 1;
  const today = platformDayNumber(Date.now());
  const weekStarts = new Set(
    Array.from(
      { length: platformDayNumber(through) + 2 - firstDay },
      (_, index) => firstDay + index,
    )
      .filter((dayNumber) => !calendar.hasClosingGap(dayNumber))
      .map(weekStartOf)
      .filter((weekStart) => weekStart <= today),
  );
  if (!weekStarts.size) return { calendar, quietStarts: new Map() };

  const quietStarts = await loadQuietStartMinutes(
    db,
    organizationId,
    openingHours,
    [...weekStarts],
  );

  return {
    calendar: openingCalendar(
      openingHours,
      specials,
      (dayNumber) =>
        quietStarts.get(weekStartOf(dayNumber))?.minutes ??
        DEFAULT_BUSINESS_DAY_START_MINUTES,
    ),
    quietStarts,
  };
};

export const loadOpeningCalendar = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  from: number,
  through = from,
): Promise<OpeningCalendar> =>
  (await loadCalendarWithQuietStarts(db, organizationId, from, through))
    .calendar;

export const loadBusinessDay = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  from: number,
  through = from,
): Promise<BusinessDay> =>
  businessDayOf(await loadOpeningCalendar(db, organizationId, from, through));

export interface BusinessDayInfo {
  basis: BusinessDayBasis;
  date: string;
  endsAt: Date;
  startsAt: Date;
}

export const loadBusinessDayInfo = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  now: number,
): Promise<BusinessDayInfo> => {
  const { calendar, quietStarts } = await loadCalendarWithQuietStarts(
    db,
    organizationId,
    now,
    now + DAY_MS,
  );
  const dayNumber = businessDayNumberAt(calendar, now);

  return {
    basis: calendar.hasClosingGap(dayNumber)
      ? 'closingGap'
      : (quietStarts.get(weekStartOf(dayNumber))?.basis ?? 'default'),
    date: platformDateString(new Date(dayNumber * DAY_MS)),
    endsAt: new Date(calendar.businessDayStart(dayNumber + 1)),
    startsAt: new Date(calendar.businessDayStart(dayNumber)),
  };
};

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
