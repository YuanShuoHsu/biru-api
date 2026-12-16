import { median, SAMPLE_WEEKS } from '../inventory/batch-suggestions.js';

export const STAFFING_DATA_SOURCES = ['store', 'brand', 'default'] as const;

export type StaffingDataSource = (typeof STAFFING_DATA_SOURCES)[number];

const MIN_SAMPLE_WEEKS = 4;

export const DEFAULT_ORDERS_PER_STAFF_HOUR = 6;

const WEEK_HOURS = 7 * 24;

export const sameWeekdayHours = (
  hour: number,
  beforeHour: number,
): number[] => {
  const skipWeeks = Math.max(
    1,
    Math.floor((hour - beforeHour) / WEEK_HOURS) + 1,
  );

  return Array.from(
    { length: SAMPLE_WEEKS },
    (_, index) => hour - WEEK_HOURS * (skipWeeks + index),
  );
};

interface TeamSupply {
  teamId: string;
  teamName: string;
  available: number;
  scheduledHours: number;
}

export interface StaffingSamples {
  storeOrders: number[];
  brandOrdersPerStore: number[];
  storeOrdersPerStaff: number[];
  brandOrdersPerStaff: number[];
}

const mean = (values: number[]) =>
  values.reduce((total, value) => total + value, 0) / values.length;

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

const storeOrBrand = (
  store: number[],
  brand: number[],
  brandValue: (values: number[]) => number,
) => {
  if (store.length >= MIN_SAMPLE_WEEKS)
    return { value: median(store)!, source: 'store' as const };
  if (brand.length >= MIN_SAMPLE_WEEKS)
    return { value: brandValue(brand), source: 'brand' as const };
  return null;
};

const allocate = (requiredStaff: number, teams: TeamSupply[]) => {
  const staff = teams.map(({ available }) => Math.min(1, available));
  const byHistory = teams.some(
    ({ available, scheduledHours }) => available > 0 && scheduledHours > 0,
  );
  let extra = requiredStaff - staff.reduce((total, count) => total + count, 0);
  for (; extra > 0; extra--) {
    const quotients = teams.map((team, index) =>
      staff[index] < team.available
        ? (byHistory ? team.scheduledHours : 1) / staff[index]
        : -1,
    );
    const next = quotients.indexOf(Math.max(...quotients));
    if (!(quotients[next] >= 0)) break;
    staff[next]++;
  }

  return teams.map(({ teamId, teamName }, index) => ({
    teamId,
    teamName,
    staff: staff[index],
  }));
};

export const staffingDemand = (
  {
    storeOrders,
    brandOrdersPerStore,
    storeOrdersPerStaff,
    brandOrdersPerStaff,
  }: StaffingSamples,
  teams: TeamSupply[],
) => {
  const forecast = storeOrBrand(storeOrders, brandOrdersPerStore, mean);
  const capacity = storeOrBrand(
    storeOrdersPerStaff,
    brandOrdersPerStaff,
    (values) => median(values)!,
  ) ?? { value: DEFAULT_ORDERS_PER_STAFF_HOUR, source: 'default' as const };
  const requiredStaff = Math.max(
    teams.filter(({ available }) => available > 0).length,
    forecast ? Math.ceil(forecast.value / capacity.value - 1e-9) : 0,
  );

  return {
    forecastOrders: forecast && oneDecimal(forecast.value),
    forecastSource: forecast?.source ?? ('default' as const),
    ordersPerStaff: oneDecimal(capacity.value),
    capacitySource: capacity.source,
    requiredStaff,
    teams: allocate(requiredStaff, teams),
  };
};
