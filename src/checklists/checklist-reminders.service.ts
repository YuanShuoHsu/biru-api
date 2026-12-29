import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  and,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
} from 'drizzle-orm';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import type { OpeningCalendar } from '../common/utils/opening-hours.js';
import { attendanceEvent } from '../db/schema/attendance.js';
import {
  checklistRun,
  checklistRunItem,
  type ChecklistTiming,
} from '../db/schema/checklists.js';
import { order } from '../db/schema/orders.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  businessDayNumberAt,
  loadOpeningCalendar,
} from '../inventory/offer-daily-limit.js';
import { MailsService } from '../mails/mails.service.js';
import { NotificationsService } from '../push/notifications.service.js';
import { StaffNotificationsService } from '../push/staff-notifications.service.js';

import { isFilled, snapshotOf } from './checklist-runs.service.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';
import type { ChecklistTemplateDto } from './dto/checklist-template.dto.js';

const OPENING_GRACE_MS = 30 * 60_000;
const CLOSING_GRACE_MS = 60 * 60_000;

interface Store {
  createdAt: Date;
  id: string;
  name: string;
  slug: string;
}

interface BusinessDay {
  date: string;
  end: Date;
  start: Date;
}

const businessDayAt = (
  calendar: OpeningCalendar,
  dayNumber: number,
): BusinessDay => ({
  date: platformDateString(new Date(dayNumber * DAY_MS)),
  end: new Date(calendar.businessDayStart(dayNumber + 1)),
  start: new Date(calendar.businessDayStart(dayNumber)),
});

const dueTimings = (
  calendar: OpeningCalendar,
  dayNumber: number,
  now: Date,
): ChecklistTiming[] => {
  const span = calendar.openingSpan(dayNumber);
  if (!span) return [];

  return [
    ...(calendar.hasClosingGap(dayNumber) &&
    span.opensAt + OPENING_GRACE_MS <= now.getTime()
      ? (['opening'] as const)
      : []),
    ...(calendar.hasClosingGap(dayNumber + 1) &&
    span.closesAt + CLOSING_GRACE_MS <= now.getTime()
      ? (['closing', 'anytime'] as const)
      : []),
  ];
};

@Injectable()
export class ChecklistRemindersService {
  private readonly logger = new Logger(ChecklistRemindersService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly templatesService: ChecklistTemplatesService,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
    private readonly staffNotifications: StaffNotificationsService,
  ) {}

  async checkStores(
    now = new Date(),
  ): Promise<{ recorded: number; reminded: number }> {
    const stores = await this.db
      .select({
        createdAt: organization.createdAt,
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      })
      .from(organization)
      .where(isNull(organization.closedAt));

    let recorded = 0;
    let reminded = 0;
    for (const store of stores)
      try {
        const calendar = await loadOpeningCalendar(
          this.db,
          store.id,
          now.getTime() - DAY_MS,
          now.getTime(),
        );
        const today = businessDayNumberAt(calendar, now.getTime());

        if (calendar.isOpenOn(today - 1))
          recorded += await this.recordUnfilled(
            store,
            businessDayAt(calendar, today - 1),
          );

        const timings = dueTimings(calendar, today, now);
        if (timings.length)
          reminded += await this.remind(
            store,
            businessDayAt(calendar, today),
            timings,
            now,
          );
      } catch (error) {
        this.logger.error(`檢查門市 ${store.id} 的檢查表失敗`, error);
      }

    return { recorded, reminded };
  }

  private async recordUnfilled(
    store: Store,
    day: BusinessDay,
  ): Promise<number> {
    const templates = await this.templatesWithoutRun(
      store,
      day,
      undefined,
      // 營業日結束後才改過的範本，當時可能是停用的
      ({ storeUpdatedAt, updatedAt }) =>
        updatedAt < day.end && (!storeUpdatedAt || storeUpdatedAt < day.end),
    );
    if (!templates.length || !(await this.hasOperated(store.id, day))) return 0;

    const recorded = await this.db
      .insert(checklistRun)
      .values(
        templates.map((template) => ({
          businessDate: day.date,
          id: randomUUID(),
          organizationId: store.id,
          startedAt: null,
          templateId: template.id,
          templateSnapshot: snapshotOf(template),
        })),
      )
      .onConflictDoNothing()
      .returning({ id: checklistRun.id });

    return recorded.length;
  }

  private async remind(
    store: Store,
    day: BusinessDay,
    timings: ChecklistTiming[],
    now: Date,
  ): Promise<number> {
    const templates = await this.templatesWithoutRun(
      store,
      day,
      or(
        isNotNull(checklistRun.completedAt),
        isNotNull(checklistRun.remindedAt),
      ),
      ({ timing }) => timings.includes(timing),
    );
    if (
      !templates.length ||
      !(await this.hasOperated(store.id, { ...day, end: now }))
    )
      return 0;

    const claimed = await this.db
      .insert(checklistRun)
      .values(
        templates.map((template) => ({
          businessDate: day.date,
          id: randomUUID(),
          organizationId: store.id,
          remindedAt: now,
          startedAt: null,
          templateId: template.id,
          templateSnapshot: snapshotOf(template),
        })),
      )
      .onConflictDoUpdate({
        target: [
          checklistRun.organizationId,
          checklistRun.templateId,
          checklistRun.businessDate,
        ],
        set: { remindedAt: now },
        setWhere: and(
          isNull(checklistRun.completedAt),
          isNull(checklistRun.remindedAt),
        ),
      })
      .returning({
        id: checklistRun.id,
        templateSnapshot: checklistRun.templateSnapshot,
      });
    if (!claimed.length) return 0;

    const items = await this.db
      .select({
        checked: checklistRunItem.checked,
        runId: checklistRunItem.runId,
        value: checklistRunItem.value,
      })
      .from(checklistRunItem)
      .where(
        inArray(
          checklistRunItem.runId,
          claimed.map(({ id }) => id),
        ),
      );
    const checklists = claimed.map(({ id, templateSnapshot }) => ({
      filled: items.filter((item) => item.runId === id && isFilled(item))
        .length,
      name: templateSnapshot.name,
      total: templateSnapshot.items.length,
    }));

    return this.notify(store, day, checklists, claimed[0].id, now);
  }

  private async notify(
    store: Store,
    day: BusinessDay,
    checklists: { filled: number; name: string; total: number }[],
    tagId: string,
    now: Date,
  ): Promise<number> {
    const userIds = await this.staffNotifications.recipients(
      store.id,
      'onShiftAndManagers',
      undefined,
      now,
    );
    if (!userIds.length) return 0;

    const recipients = await this.db
      .select({ email: user.email, id: user.id, lang: user.lang })
      .from(user)
      .where(inArray(user.id, userIds));
    const path = `/checklists/today?${new URLSearchParams({ organization: store.slug })}`;

    const notified = await Promise.all(
      recipients.map(async ({ id, ...recipient }) => {
        try {
          const pushed = await this.notifications.pushToAdminUsers([id], {
            title: 'push.staff_checklist_incomplete.title',
            body: 'push.staff_checklist_incomplete.body',
            args: { organizationName: store.name },
            localizedArgs: (lang) => ({
              checklists: new Intl.ListFormat(lang, {
                type: 'conjunction',
              }).format(checklists.map(({ name }) => name)),
            }),
            path,
            tag: `checklist-incomplete:${tagId}`,
            ttlSeconds: Math.floor((day.end.getTime() - now.getTime()) / 1000),
          });
          if (!pushed)
            await this.mails.sendChecklistReminder({
              checklists,
              deadline: day.end,
              organizationName: store.name,
              path,
              recipient,
            });

          return true;
        } catch (error) {
          this.logger.error(error);
          return false;
        }
      }),
    );

    return notified.filter(Boolean).length;
  }

  private async templatesWithoutRun(
    store: Store,
    { date, start }: BusinessDay,
    runCondition: SQL | undefined,
    matches: (template: ChecklistTemplateDto) => boolean,
  ): Promise<ChecklistTemplateDto[]> {
    // 品牌共用範本比新門市早建立，開店當天不能算漏填
    if (store.createdAt >= start) return [];

    const [templates, runs] = await Promise.all([
      this.templatesService.findInUse(store.id),
      this.db
        .select({ templateId: checklistRun.templateId })
        .from(checklistRun)
        .where(
          and(
            eq(checklistRun.organizationId, store.id),
            eq(checklistRun.businessDate, date),
            isNotNull(checklistRun.templateId),
            runCondition,
          ),
        ),
    ]);
    const templateIds = new Set(runs.map(({ templateId }) => templateId));

    return templates.filter(
      (template) =>
        template.createdAt < start &&
        !templateIds.has(template.id) &&
        matches(template),
    );
  }

  // 沒設公休的臨時休息與開店前的準備期間都沒有訂單也沒有打卡，不算漏填
  private async hasOperated(
    organizationId: string,
    { end, start }: Pick<BusinessDay, 'end' | 'start'>,
  ): Promise<boolean> {
    const orders = this.db
      .select({ id: order.id })
      .from(order)
      .where(
        and(
          eq(order.sellerId, organizationId),
          gte(order.createdAt, start),
          lt(order.firedAt, end),
        ),
      );
    const punches = this.db
      .select({ id: attendanceEvent.id })
      .from(attendanceEvent)
      .where(
        and(
          eq(attendanceEvent.organizationId, organizationId),
          gte(attendanceEvent.occurredAt, start),
          lt(attendanceEvent.occurredAt, end),
        ),
      );
    const [operated] = await this.db
      .select({ id: organization.id })
      .from(organization)
      .where(
        and(
          eq(organization.id, organizationId),
          or(exists(orders), exists(punches)),
        ),
      );

    return !!operated;
  }
}
