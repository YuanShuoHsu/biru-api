import { PICKUP_MIN_LEAD_MINUTES } from '../common/constants/pickup.js';

const MINUTE_MS = 60 * 1000;

const DISPLAY_STEP_MINUTES = 5;

const MIN_OBSERVED_ORDERS = 5;

const UNOBSERVED_ORDER_INTERVAL_MINUTES = 3;

const UNOBSERVED_QUEUE_MAX_MINUTES = 45;

export interface QueuedOrder {
  pickupTime: Date | null;
}

interface ReadyOrder {
  readyAt: Date;
  startedAt: Date;
}

interface ReadyOrderItems extends ReadyOrder {
  menuItemIds: string[];
}

export interface ObservedPace {
  busyMs: number;
  intervals: number;
}

export const observedPace = (
  ready: ReadyOrder[],
  staffAt: (readyAt: Date) => number = () => 1,
): ObservedPace | null => {
  if (ready.length < MIN_OBSERVED_ORDERS) return null;

  const sorted = [...ready].sort(
    (a, b) => a.readyAt.getTime() - b.readyAt.getTime(),
  );
  let busyMs = 0;
  let intervals = 0;
  for (let i = 1; i < sorted.length; i++) {
    const staff = staffAt(sorted[i].readyAt);
    if (staff <= 0) continue;
    busyMs +=
      staff *
      Math.max(
        0,
        sorted[i].readyAt.getTime() -
          Math.max(
            sorted[i - 1].readyAt.getTime(),
            sorted[i].startedAt.getTime(),
          ),
      );
    intervals++;
  }
  if (intervals < MIN_OBSERVED_ORDERS - 1 || busyMs < MINUTE_MS) return null;

  return { busyMs, intervals };
};

export const observedItemPrepMinutes = (orders: ReadyOrderItems[]) => {
  const samples = new Map<string, number[]>();
  for (const { menuItemIds, readyAt, startedAt } of orders) {
    const minutes =
      Math.max(0, readyAt.getTime() - startedAt.getTime()) / MINUTE_MS;
    for (const menuItemId of new Set(menuItemIds)) {
      const itemSamples = samples.get(menuItemId);
      if (itemSamples) itemSamples.push(minutes);
      else samples.set(menuItemId, [minutes]);
    }
  }

  return (
    menuItemId: string,
  ): { medianMinutes: number | null; sampleSize: number } => {
    const minutes = [...(samples.get(menuItemId) ?? [])].sort((a, b) => a - b);
    const middle = Math.floor(minutes.length / 2);
    return {
      medianMinutes:
        minutes.length < MIN_OBSERVED_ORDERS
          ? null
          : Math.round(
              minutes.length % 2
                ? minutes[middle]
                : (minutes[middle - 1] + minutes[middle]) / 2,
            ),
      sampleSize: minutes.length,
    };
  };
};

export const itemLeadTimeMinutes = (
  leadTimeOf: (menuItemId: string) => number,
  menuItemId: string,
  addOns: { menuItemId: string }[],
): number =>
  Math.max(
    leadTimeOf(menuItemId),
    ...addOns.map((addOn) => leadTimeOf(addOn.menuItemId)),
  );

export const orderPrepMinutes = (itemLeadMinutes: number[]): number =>
  Math.max(PICKUP_MIN_LEAD_MINUTES, ...itemLeadMinutes);

export const estimatePrepMinutes = (
  queue: QueuedOrder[],
  ownPrepMinutes: number,
  now: Date,
  pace: ObservedPace | null = null,
): { minutes: number; queuedOrders: number } => {
  const asSoonAsReady = queue.filter((queued) => !queued.pickupTime);
  const scheduled = queue
    .filter((queued) => queued.pickupTime)
    .sort((a, b) => a.pickupTime!.getTime() - b.pickupTime!.getTime());

  let minutes = ownPrepMinutes;
  let queuedOrders = 0;
  for (const queued of [...asSoonAsReady, ...scheduled]) {
    if (
      queued.pickupTime &&
      queued.pickupTime.getTime() >= now.getTime() + minutes * MINUTE_MS
    )
      break;

    queuedOrders++;
    minutes =
      ownPrepMinutes +
      (pace
        ? (queuedOrders * pace.busyMs) / (pace.intervals * MINUTE_MS)
        : Math.min(
            queuedOrders * UNOBSERVED_ORDER_INTERVAL_MINUTES,
            UNOBSERVED_QUEUE_MAX_MINUTES,
          ));
  }

  return { minutes, queuedOrders };
};

export const displayPrepMinutes = (minutes: number): number =>
  Math.ceil(minutes / DISPLAY_STEP_MINUTES) * DISPLAY_STEP_MINUTES;
