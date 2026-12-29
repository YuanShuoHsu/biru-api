import { Inject, Injectable } from '@nestjs/common';

import { and, eq, isNull } from 'drizzle-orm';

import {
  DAY_MS,
  platformDateString,
  platformDayNumber,
} from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import {
  findSpecialHours,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { SAMPLE_WEEKS } from '../inventory/batch-suggestions.js';
import { isCountedOrder } from '../orders/counted-orders.js';
import { hourStart, loadHourlyOrders } from '../orders/hourly-orders.js';

import type { OffPeakHoursResponseDto } from './dto/off-peak-hours.dto.js';
import { offPeakHoursOf } from './off-peak-hours.js';

@Injectable()
export class OffPeakHoursService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getOffPeakHours(
    organizationId: string,
    now = new Date(),
  ): Promise<OffPeakHoursResponseDto> {
    const today = platformDayNumber(now.getTime());
    const fromDay = today - SAMPLE_WEEKS * 7;
    const since = new Date(hourStart(fromDay * 24));
    const until = new Date(hourStart(today * 24) - DAY_MS);

    const [store, specialHours, hourlyOrders] = await Promise.all([
      this.db.query.organization.findFirst({
        columns: { openingHours: true },
        where: eq(organization.id, organizationId),
      }),
      findSpecialHours(this.db, organizationId, since, now),
      loadHourlyOrders(this.db, organizationId, fromDay, today, {
        where: and(
          isCountedOrder,
          isNull(order.prepaidPlanId),
          isNull(order.staffEmployeeId),
        ),
      }),
    ]);
    if (!store) throw organizationNotFoundError();

    return {
      since: platformDateString(since),
      until: platformDateString(until),
      ...offPeakHoursOf(
        hourlyOrders,
        openingCalendar(store.openingHours, specialHours),
        fromDay,
        today,
      ),
    };
  }
}
