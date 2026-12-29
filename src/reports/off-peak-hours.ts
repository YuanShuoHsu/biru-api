import {
  DAYS,
  type Day,
  type OpeningCalendar,
  weekdayOf,
} from '../common/utils/opening-hours.js';
import { hourStart, type HourlyOrders } from '../orders/hourly-orders.js';

import type { OffPeakHoursResponseDto } from './dto/off-peak-hours.dto.js';

const MIN_SAMPLE_DAYS = 4;
// 平均每格少於這個單量時，少一半很可能只是隨機起伏
const MIN_ORDERS_PER_SLOT = 8;
const OFF_PEAK_RATIO = 0.5;
const MIN_OFF_PEAK_HOURS = 2;

interface Slot {
  day: Day;
  hour: number;
  days: number;
  orders: number;
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

const clock = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;

const consecutiveRuns = (hours: number[]): number[][] =>
  hours.reduce<number[][]>((runs, hour) => {
    const run = runs.at(-1);
    if (run && run.at(-1) === hour - 1) run.push(hour);
    else runs.push([hour]);
    return runs;
  }, []);

export const offPeakHoursOf = (
  hourlyOrders: HourlyOrders[],
  calendar: Pick<OpeningCalendar, 'minutesUntilClose'>,
  fromDay: number,
  throughDay: number,
): Omit<OffPeakHoursResponseDto, 'since' | 'until'> => {
  const ordersByHour = new Map(
    hourlyOrders.map(({ hour, orders }) => [hour, orders]),
  );
  // 第一張訂單之前可能還沒開店，算進去會把平均拉低
  const firstDay = Math.max(
    fromDay,
    Math.floor(Math.min(...ordersByHour.keys()) / 24),
  );

  const slots = DAYS.flatMap((day) =>
    Array.from({ length: 24 }, (_, hour): Slot => ({
      day,
      hour,
      days: 0,
      orders: 0,
    })),
  );
  for (let day = firstDay; day < throughDay; day++)
    for (let hour = 0; hour < 24; hour++) {
      const at = day * 24 + hour;
      if (calendar.minutesUntilClose(new Date(hourStart(at)), 60) < 60)
        continue;

      const slot = slots[DAYS.indexOf(weekdayOf(day)) * 24 + hour];
      slot.days++;
      slot.orders += ordersByHour.get(at) ?? 0;
    }

  const sampled = slots.filter(({ days }) => days >= MIN_SAMPLE_DAYS);
  if (!sampled.length)
    return {
      averageOrders: null,
      hasEnoughData: false,
      hours: [],
      suggestedHours: null,
    };

  const sum = (key: 'days' | 'orders') =>
    sampled.reduce((total, slot) => total + slot[key], 0);
  const average = sum('orders') / sum('days');
  const hasEnoughData = sum('orders') / sampled.length >= MIN_ORDERS_PER_SLOT;

  const runs = hasEnoughData
    ? DAYS.flatMap((day) =>
        consecutiveRuns(
          sampled
            .filter(
              (slot) =>
                slot.day === day &&
                slot.orders / slot.days < average * OFF_PEAK_RATIO,
            )
            .map(({ hour }) => hour),
        )
          .filter((hours) => hours.length >= MIN_OFF_PEAK_HOURS)
          .map((hours) => ({ day, hours })),
      )
    : [];

  const daysByRange = new Map<string, Day[]>();
  for (const { day, hours } of runs) {
    const range = `${clock(hours[0])}-${clock(hours[hours.length - 1] + 1)}`;
    daysByRange.set(range, [...(daysByRange.get(range) ?? []), day]);
  }

  return {
    averageOrders: oneDecimal(average),
    hasEnoughData,
    hours: sampled.map(({ day, days, hour, orders }) => ({
      day,
      hour,
      averageOrders: oneDecimal(orders / days),
      isOffPeak: runs.some(
        (run) => run.day === day && run.hours.includes(hour),
      ),
    })),
    suggestedHours:
      [...daysByRange]
        .map(([range, days]) => `${days.join(',')} ${range}`)
        .join('\n') || null,
  };
};
