import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  or,
  sql,
} from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { notBanned } from '../common/utils/users.js';
import { equipment, equipmentMaintenanceTask } from '../db/schema/equipment.js';
import { member, organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import {
  dueAtSql,
  isOverdue,
  MAINTENANCE_REMINDER_DAYS,
  servingsReachedSql,
  servingsSinceLastSql,
} from './maintenance-due.js';

const EQUIPMENT_PAGE = '/equipment';

@Injectable()
export class EquipmentNotificationsService {
  private readonly logger = new Logger(EquipmentNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  async notifyMaintenanceDigest(now = new Date()): Promise<number> {
    const today = platformMidnight(now.getTime());
    const endOfToday = new Date(today + DAY_MS);
    const until = new Date(today + MAINTENANCE_REMINDER_DAYS * DAY_MS);

    const tasks = await this.db
      .select({
        organizationId: equipment.organizationId,
        equipmentName: equipment.name,
        name: equipmentMaintenanceTask.name,
        dueAt: dueAtSql(),
        intervalServings: equipmentMaintenanceTask.intervalServings,
        servingsSinceLast: servingsSinceLastSql(),
      })
      .from(equipmentMaintenanceTask)
      .innerJoin(
        equipment,
        eq(equipment.id, equipmentMaintenanceTask.equipmentId),
      )
      .innerJoin(organization, eq(organization.id, equipment.organizationId))
      .where(
        and(
          isNull(organization.closedAt),
          or(
            lt(dueAtSql(), utcTimestampParam(endOfToday)),
            // 週期不超過提醒天數的項目，做完隔天又會落在提醒範圍內，信會天天寄
            and(
              lt(dueAtSql(), utcTimestampParam(until)),
              gt(
                equipmentMaintenanceTask.intervalDays,
                MAINTENANCE_REMINDER_DAYS,
              ),
            ),
            servingsReachedSql(),
          ),
        ),
      )
      .orderBy(
        desc(servingsReachedSql()),
        sql`${dueAtSql()} asc nulls first`,
        asc(equipmentMaintenanceTask.id),
      );
    if (!tasks.length) return 0;

    const recipients = await this.db
      .select({
        organizationId: member.organizationId,
        email: user.email,
        lang: user.lang,
        storeName: organization.name,
        storeSlug: organization.slug,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(
        and(
          inArray(member.organizationId, [
            ...new Set(tasks.map(({ organizationId }) => organizationId)),
          ]),
          notBanned(now),
        ),
      );

    let notified = 0;
    for (const recipient of recipients) {
      const ofStore = tasks
        .filter(
          ({ organizationId }) => organizationId === recipient.organizationId,
        )
        .map(
          ({
            equipmentName,
            name,
            dueAt,
            intervalServings,
            servingsSinceLast,
          }) => ({
            equipmentName,
            name,
            dueAt,
            intervalServings,
            servingsSinceLast,
          }),
        );
      const pending = ofStore.filter((line) => !isOverdue(line, now));

      try {
        await this.mails.sendMaintenanceDigest({
          recipient,
          organizationName: recipient.storeName,
          path: `${EQUIPMENT_PAGE}?${new URLSearchParams({ organization: recipient.storeSlug })}`,
          overdue: ofStore.filter((line) => isOverdue(line, now)),
          dueToday: pending.filter(({ dueAt }) => dueAt! < endOfToday),
          dueSoon: pending.filter(({ dueAt }) => dueAt! >= endOfToday),
        });
        notified += 1;
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }
}
