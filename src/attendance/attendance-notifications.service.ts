import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';
import { randomUUID } from 'node:crypto';

import { isAuthorized } from '../auth/permissions.js';
import { DAY_MS, PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import { findStoreMembers, notBanned } from '../common/utils/users.js';
import {
  attendanceAnnualLeaveNotice,
  attendanceEmployee,
  attendanceEvent,
  attendanceRequest,
  attendanceShift,
  type FoodHygieneStatus,
} from '../db/schema/attendance.js';
import type { Language } from '../db/schema/enums.js';
import {
  member,
  organization,
  team,
  teamMember,
} from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { MailsService } from '../mails/mails.service.js';
import { NotificationsService } from '../push/notifications.service.js';

import {
  ATTENDANCE_REQUEST_REVIEWED_EVENT,
  ATTENDANCE_REQUEST_SUBMITTED_EVENT,
  ATTENDANCE_SHIFT_RESCHEDULED_EVENT,
  ATTENDANCE_SHIFTS_CANCELLED_EVENT,
  ATTENDANCE_SHIFTS_PUBLISHED_EVENT,
  AVAILABILITY_REQUESTED_EVENT,
  type AvailabilityRequestedEvent,
  OVERTIME_REVOCATION_REQUESTED_EVENT,
  OVERTIME_REVOCATION_REVIEWED_EVENT,
  type AttendanceRequestReviewedEvent,
  type AttendanceRequestSubmittedEvent,
  type AttendanceShiftRescheduledEvent,
  type AttendanceShiftsCancelledEvent,
  type AttendanceShiftsPublishedEvent,
  type OvertimeRevocationRequestedEvent,
  type OvertimeRevocationReviewedEvent,
  OPEN_SHIFTS_ADDED_EVENT,
  type OpenShiftsAddedEvent,
  SHIFT_RELEASE_FILLED_EVENT,
  type ShiftReleaseFilledEvent,
  SHIFT_SWAP_REQUESTED_EVENT,
  type ShiftSwapRequestedEvent,
} from './attendance-notification.events.js';
import { punchLeewayMs } from './attendance-rules.js';
import {
  AttendanceShiftsService,
  groupBy,
} from './attendance-shifts.service.js';
import { loadEmployeeHours, weeklyMinutesOf } from './employee-hours.js';
import { employeeStatusSql } from './employee-status.js';
import {
  healthCheckStatusSql,
  hygieneTrainingMissedYearsSql,
  hygieneTrainingStatusSql,
} from './food-hygiene-status.js';
import { anniversary, annualLeaveLedger } from './leave-rules.js';
import { reviewerUserIds } from './review-separation.js';
import { unfinishedShift } from './shift-queries.js';

const REVIEW_PAGES = {
  parentalReturn: '/attendance/leave/parental-returns',
  default: '/attendance/schedule/reviews',
} as const;

const EMPLOYEES_PAGE = '/attendance/settings/employees';

const MY_REQUESTS_PAGE = '/attendance/mine/requests';

const MY_LEAVE_PAGE = '/attendance/mine/leave';

const MY_SHIFTS_PAGE = '/attendance/mine/shifts';

const OPEN_SHIFTS_PAGE = '/attendance/mine/open-shifts';

// 勞基法施行細則 §24 III：取得特休權利之日起 30 日內告知
const ENTITLEMENT_NOTICE_DAYS = 30;

const MISSING_CLOCK_OUT_LOOKBACK_MS = 7 * DAY_MS;

const REQUEST_PUSH_TTL_SECONDS = 28 * 24 * 60 * 60;

const formatPeriod = (lang: Language, startsAt: Date, endsAt: Date) =>
  new Intl.DateTimeFormat(lang, {
    dateStyle: 'medium',
    hourCycle: 'h23',
    timeStyle: 'short',
    timeZone: PLATFORM_TIMEZONE,
  }).formatRange(startsAt, endsAt);

const formatDateRange = (lang: Language, from: Date, to: Date) =>
  new Intl.DateTimeFormat(lang, {
    dateStyle: 'medium',
    timeZone: PLATFORM_TIMEZONE,
  }).formatRange(from, to);

@Injectable()
export class AttendanceNotificationsService {
  private readonly logger = new Logger(AttendanceNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly shiftsService: AttendanceShiftsService,
    private readonly notifications: NotificationsService,
    private readonly i18n: I18nService<I18nTranslations>,
  ) {}

  private requestArgs(
    lang: Language,
    {
      kind,
      startsAt,
      endsAt,
    }: AttendanceRequestSubmittedEvent | AttendanceRequestReviewedEvent,
  ) {
    return {
      period: formatPeriod(lang, startsAt, endsAt),
      requestName: this.i18n.t(`mail.attendance_notification.kinds.${kind}`, {
        lang,
      }),
    };
  }

  private async context(organizationId: string, employeeId: string) {
    const [[store], [employee]] = await Promise.all([
      this.db
        .select({ name: organization.name, slug: organization.slug })
        .from(organization)
        .where(eq(organization.id, organizationId)),
      this.db
        .select({
          userId: user.id,
          email: user.email,
          lang: user.lang,
          name: user.name,
          mailable: sql<boolean>`coalesce(${notBanned(new Date())}, false)`,
        })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .where(
          and(
            eq(attendanceEmployee.id, employeeId),
            eq(attendanceEmployee.organizationId, organizationId),
          ),
        ),
    ]);
    return store && employee ? { store, employee } : null;
  }

  @OnEvent(ATTENDANCE_REQUEST_SUBMITTED_EVENT, { async: true })
  async onSubmitted(event: AttendanceRequestSubmittedEvent) {
    try {
      const context = await this.context(
        event.organizationId,
        event.employeeId,
      );
      if (!context) return;
      const userIds = (
        await reviewerUserIds(
          this.db,
          event.organizationId,
          event.kind === 'parentalReturn'
            ? 'parentalReturn'
            : 'attendanceRequest',
        )
      ).filter((userId) => userId !== context.employee.userId);
      if (!userIds.length) return;
      const reviewers = await this.db
        .select({
          id: user.id,
          email: user.email,
          lang: user.lang,
          name: user.name,
        })
        .from(user)
        .where(and(inArray(user.id, userIds), notBanned(new Date())));
      const path = `${
        event.kind === 'parentalReturn'
          ? REVIEW_PAGES.parentalReturn
          : REVIEW_PAGES.default
      }?organization=${context.store.slug}`;
      await Promise.all(
        reviewers.map(async (reviewer) => {
          const pushed = await this.notifications.pushToAdminUsers(
            [reviewer.id],
            {
              title: 'push.attendance_submitted.title',
              body: 'push.attendance_submitted.body',
              args: {
                employeeName: context.employee.name,
                organizationName: context.store.name,
              },
              localizedArgs: (lang) => this.requestArgs(lang, event),
              path,
              tag: `attendance-request-submitted:${event.employeeId}:${event.kind}:${event.startsAt.toISOString()}`,
              ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
            },
          );
          if (pushed) return;
          await this.mails.sendAttendanceNotification({
            recipient: reviewer,
            direction: 'submitted',
            kind: event.kind,
            employeeName: context.employee.name,
            organizationName: context.store.name,
            path,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
          });
        }),
      );
    } catch (error) {
      this.logger.error(error);
    }
  }

  async notifyAnnualLeaveEntitlements(now = new Date()) {
    const windowStart = new Date(
      now.getTime() - ENTITLEMENT_NOTICE_DAYS * 24 * 60 * 60 * 1000,
    );
    const employees = (
      await this.db
        .select({
          id: attendanceEmployee.id,
          organizationId: attendanceEmployee.organizationId,
          hiredAt: attendanceEmployee.hiredAt,
          email: user.email,
          lang: user.lang,
          storeName: organization.name,
          storeSlug: organization.slug,
        })
        .from(attendanceEmployee)
        .innerJoin(user, eq(user.id, attendanceEmployee.userId))
        .innerJoin(
          organization,
          eq(organization.id, attendanceEmployee.organizationId),
        )
        .where(
          and(
            lte(attendanceEmployee.hiredAt, now),
            or(
              isNull(attendanceEmployee.terminatedAt),
              gt(attendanceEmployee.terminatedAt, now),
            ),
          ),
        )
    ).filter((employee) => anniversary(employee.hiredAt, 6) <= now);
    if (!employees.length) return 0;
    const hours = await loadEmployeeHours(this.db, employees);
    const candidates = employees.flatMap((employee) => {
      const period = annualLeaveLedger(
        employee.hiredAt,
        now,
        weeklyMinutesOf(hours.get(employee.id)!),
      ).at(-1);
      return period &&
        period.minutes > 0 &&
        period.start > windowStart &&
        period.start <= now
        ? [{ employee, period }]
        : [];
    });
    let notified = 0;
    for (const { employee, period } of candidates) {
      try {
        await this.db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(attendanceAnnualLeaveNotice)
            .values({
              id: randomUUID(),
              organizationId: employee.organizationId,
              employeeId: employee.id,
              periodStart: period.start,
              periodEnd: period.end,
              grantedMinutes: period.minutes,
            })
            .onConflictDoNothing()
            .returning({ id: attendanceAnnualLeaveNotice.id });
          if (!inserted) return;
          await this.mails.sendAnnualLeaveEntitlement({
            recipient: employee,
            organizationName: employee.storeName,
            path: `${MY_LEAVE_PAGE}?organization=${employee.storeSlug}`,
            periodStart: period.start,
            periodEnd: period.end,
            grantedMinutes: period.minutes,
          });
          notified += 1;
        });
      } catch (error) {
        this.logger.error(error);
      }
    }
    return notified;
  }

  async notifyMissingClockOuts(now = new Date()) {
    const scope = and(
      ne(attendanceShift.status, 'cancelled'),
      isNull(attendanceShift.missingClockOutRemindedAt),
      gt(
        attendanceShift.endsAt,
        new Date(now.getTime() - MISSING_CLOCK_OUT_LOOKBACK_MS),
      ),
      lte(attendanceShift.endsAt, now),
      unfinishedShift,
      sql`EXISTS (SELECT 1 FROM ${attendanceEvent} punched
        WHERE punched.shift_id = ${attendanceShift.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${attendanceRequest} pending
        WHERE pending.shift_id = ${attendanceShift.id}
          AND pending.kind = 'correction' AND pending.status = 'pending')`,
    );
    const stores = await this.db
      .selectDistinct({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      })
      .from(attendanceShift)
      .innerJoin(
        organization,
        eq(organization.id, attendanceShift.organizationId),
      )
      .where(scope);

    let notified = 0;
    for (const store of stores) {
      try {
        const { data, total } = await this.shiftsService.shifts(
          { organizationId: store.id, role: 'owner', userId: '' },
          { limit: 500, sortBy: 'startsAt', sortDirection: 'asc' },
          false,
          scope,
        );
        if (total > data.length)
          this.logger.warn(
            `Organization ${store.id} has ${total} shifts to check for a missing clock-out; only ${data.length} were checked`,
          );

        const due = data.filter(
          (shift) =>
            shift.missingClockOut &&
            shift.endsAt.getTime() + punchLeewayMs(shift) <= now.getTime(),
        );
        if (!due.length) continue;

        const recipients = await this.db
          .select({
            email: user.email,
            employeeId: attendanceEmployee.id,
            lang: user.lang,
          })
          .from(attendanceEmployee)
          .innerJoin(user, eq(user.id, attendanceEmployee.userId))
          .where(
            and(
              inArray(
                attendanceEmployee.id,
                due.map(({ employeeId }) => employeeId),
              ),
              notBanned(now),
            ),
          );

        for (const shift of due) {
          const recipient = recipients.find(
            ({ employeeId }) => employeeId === shift.employeeId,
          );

          try {
            await this.db.transaction(async (tx) => {
              const [claimed] = await tx
                .update(attendanceShift)
                .set({ missingClockOutRemindedAt: new Date() })
                .where(
                  and(
                    eq(attendanceShift.id, shift.id),
                    isNull(attendanceShift.missingClockOutRemindedAt),
                  ),
                )
                .returning({ id: attendanceShift.id });
              if (!claimed || !recipient) return;
              await this.mails.sendMissingClockOut({
                recipient: { email: recipient.email, lang: recipient.lang },
                organizationName: store.name,
                path: `${MY_SHIFTS_PAGE}?organization=${store.slug}`,
                startsAt: shift.startsAt,
                endsAt: shift.endsAt,
              });
              notified += 1;
            });
          } catch (error) {
            this.logger.error(error);
          }
        }
      } catch (error) {
        this.logger.error(error);
      }
    }
    return notified;
  }

  @OnEvent(ATTENDANCE_REQUEST_REVIEWED_EVENT, { async: true })
  async onReviewed(event: AttendanceRequestReviewedEvent) {
    try {
      const context = await this.context(
        event.organizationId,
        event.employeeId,
      );
      if (
        !context?.employee.mailable ||
        context.employee.userId === event.reviewerUserId
      )
        return;
      const [reviewer] = await this.db
        .select({ name: user.name })
        .from(user)
        .where(eq(user.id, event.reviewerUserId));
      const reviewerName = reviewer?.name ?? '';
      const path = `${MY_REQUESTS_PAGE}?organization=${context.store.slug}`;
      // 讓班核准只是開放認領，要說清楚這個班還是本人的，以免沒人來上班
      const releaseApproved =
        event.kind === 'release' && event.status === 'approved';
      const message = releaseApproved
        ? 'shift_release_approved'
        : 'attendance_reviewed';
      const pushed = await this.notifications.pushToAdminUsers(
        [context.employee.userId],
        {
          title: `push.${message}.title`,
          body: `push.${message}.body`,
          args: { organizationName: context.store.name, reviewerName },
          localizedArgs: (lang) => ({
            ...this.requestArgs(lang, event),
            result: this.i18n.t(
              `mail.attendance_notification.results.${event.status}`,
              { lang },
            ),
          }),
          path,
          tag: `attendance-request-reviewed:${event.employeeId}:${event.kind}:${event.startsAt.toISOString()}`,
          ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
        },
      );
      if (pushed) return;
      await this.mails.sendAttendanceNotification({
        recipient: context.employee,
        direction: releaseApproved ? 'release_approved' : 'reviewed',
        kind: event.kind,
        employeeName: context.employee.name,
        organizationName: context.store.name,
        path,
        reason: event.reason,
        reviewerName,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        status: event.status,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(OVERTIME_REVOCATION_REQUESTED_EVENT, { async: true })
  async onRevocationRequested(event: OvertimeRevocationRequestedEvent) {
    try {
      const context = await this.context(
        event.organizationId,
        event.employeeId,
      );
      if (
        !context?.employee.mailable ||
        context.employee.userId === event.requesterUserId
      )
        return;
      const [requester] = await this.db
        .select({ name: user.name })
        .from(user)
        .where(eq(user.id, event.requesterUserId));
      await this.notifyRevocation(event, 'requested', {
        employeeName: context.employee.name,
        organizationName: context.store.name,
        path: `${MY_REQUESTS_PAGE}?organization=${context.store.slug}`,
        reason: event.reason,
        recipient: { ...context.employee, id: context.employee.userId },
        reviewerName: requester?.name ?? '',
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(OVERTIME_REVOCATION_REVIEWED_EVENT, { async: true })
  async onRevocationReviewed(event: OvertimeRevocationReviewedEvent) {
    try {
      const context = await this.context(
        event.organizationId,
        event.employeeId,
      );
      if (!context || context.employee.userId === event.requesterUserId) return;
      const [requester] = await this.db
        .select({
          id: user.id,
          email: user.email,
          lang: user.lang,
          name: user.name,
        })
        .from(user)
        .where(and(eq(user.id, event.requesterUserId), notBanned(new Date())));
      if (!requester) return;
      await this.notifyRevocation(event, event.status, {
        employeeName: context.employee.name,
        organizationName: context.store.name,
        path: `${REVIEW_PAGES.default}?organization=${context.store.slug}`,
        recipient: requester,
        reviewerName: requester.name,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  private async notifyRevocation(
    {
      employeeId,
      startsAt,
      endsAt,
    }: OvertimeRevocationRequestedEvent | OvertimeRevocationReviewedEvent,
    stage: 'requested' | 'approved' | 'rejected',
    {
      path,
      reason,
      recipient,
      ...args
    }: {
      employeeName: string;
      organizationName: string;
      path: string;
      reason?: string;
      recipient: { email: string; id: string; lang: Language };
      reviewerName: string;
    },
  ) {
    const pushed = await this.notifications.pushToAdminUsers([recipient.id], {
      title: `push.overtime_revocation_${stage}.title`,
      body: `push.overtime_revocation_${stage}.body`,
      args,
      localizedArgs: (lang) => ({
        period: formatPeriod(lang, startsAt, endsAt),
      }),
      path,
      tag: `overtime-revocation:${employeeId}:${startsAt.toISOString()}`,
      ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
    });
    if (pushed) return;
    await this.mails.sendAttendanceNotification({
      ...args,
      recipient,
      direction: `revocation_${stage}`,
      kind: 'overtime',
      path,
      reason,
      startsAt,
      endsAt,
    });
  }

  @OnEvent(SHIFT_SWAP_REQUESTED_EVENT, { async: true })
  async onSwapRequested({
    organizationId,
    employeeId,
    requesterEmployeeId,
    offered,
    reason,
    startsAt,
    endsAt,
  }: ShiftSwapRequestedEvent) {
    try {
      const [context, requester] = await Promise.all([
        this.context(organizationId, employeeId),
        this.context(organizationId, requesterEmployeeId),
      ]);
      if (!context?.employee.mailable || !requester) return;
      const path = `${MY_REQUESTS_PAGE}?organization=${context.store.slug}`;
      const args = {
        employeeName: requester.employee.name,
        organizationName: context.store.name,
      };
      const pushed = await this.notifications.pushToAdminUsers(
        [context.employee.userId],
        {
          title: 'push.shift_swap_requested.title',
          body: 'push.shift_swap_requested.body',
          args,
          localizedArgs: (lang) => ({
            offeredPeriod: formatPeriod(lang, offered.startsAt, offered.endsAt),
            period: formatPeriod(lang, startsAt, endsAt),
          }),
          path,
          tag: `shift-swap-requested:${requesterEmployeeId}:${startsAt.toISOString()}`,
          ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
        },
      );
      if (pushed) return;
      await this.mails.sendAttendanceNotification({
        ...args,
        recipient: context.employee,
        direction: 'swap_requested',
        kind: 'swap',
        path,
        reason,
        startsAt,
        endsAt,
        offered,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(SHIFT_RELEASE_FILLED_EVENT, { async: true })
  async onReleaseFilled({
    organizationId,
    employeeId,
    claimantEmployeeId,
    startsAt,
    endsAt,
  }: ShiftReleaseFilledEvent) {
    try {
      const [context, claimant] = await Promise.all([
        this.context(organizationId, employeeId),
        this.context(organizationId, claimantEmployeeId),
      ]);
      if (!context?.employee.mailable || !claimant) return;
      const path = `${MY_SHIFTS_PAGE}?organization=${context.store.slug}`;
      const args = {
        employeeName: claimant.employee.name,
        organizationName: context.store.name,
      };
      const pushed = await this.notifications.pushToAdminUsers(
        [context.employee.userId],
        {
          title: 'push.shift_release_filled.title',
          body: 'push.shift_release_filled.body',
          args,
          localizedArgs: (lang) => ({
            period: formatPeriod(lang, startsAt, endsAt),
          }),
          path,
          tag: `shift-release-filled:${employeeId}:${startsAt.toISOString()}`,
          ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
        },
      );
      if (pushed) return;
      await this.mails.sendAttendanceNotification({
        ...args,
        recipient: context.employee,
        direction: 'release_filled',
        kind: 'release',
        path,
        startsAt,
        endsAt,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(OPEN_SHIFTS_ADDED_EVENT, { async: true })
  async onOpenShiftsAdded({
    organizationId,
    addedByUserId,
    shifts,
  }: OpenShiftsAddedEvent) {
    try {
      const employees = await this.db
        .select({
          id: attendanceEmployee.id,
          userId: attendanceEmployee.userId,
        })
        .from(attendanceEmployee)
        .where(
          and(
            eq(attendanceEmployee.organizationId, organizationId),
            eq(employeeStatusSql, 'active'),
            ne(attendanceEmployee.userId, addedByUserId),
          ),
        );
      const memberships = await this.db
        .select({ teamId: teamMember.teamId, userId: teamMember.userId })
        .from(teamMember)
        .innerJoin(team, eq(team.id, teamMember.teamId))
        .where(eq(team.organizationId, organizationId));
      await Promise.all(
        employees.map(async ({ id, userId }) => {
          const starts = shifts
            .filter(
              ({ releasedByEmployeeId, teamId }) =>
                releasedByEmployeeId !== id &&
                (!teamId ||
                  memberships.some(
                    (row) => row.teamId === teamId && row.userId === userId,
                  )),
            )
            .map(({ startsAt }) => startsAt);
          if (starts.length)
            await this.announceShifts(organizationId, id, starts, {
              announcement: 'open_shifts_available',
              page: OPEN_SHIFTS_PAGE,
            });
        }),
      );
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(AVAILABILITY_REQUESTED_EVENT, { async: true })
  async onAvailabilityRequested({
    organizationId,
    employeeIds,
  }: AvailabilityRequestedEvent) {
    await Promise.all(
      employeeIds.map(async (employeeId) => {
        try {
          const context = await this.context(organizationId, employeeId);
          if (!context?.employee.mailable) return;
          const organizationName = context.store.name;
          const path = `${MY_SHIFTS_PAGE}?organization=${context.store.slug}`;
          const pushed = await this.notifications.pushToAdminUsers(
            [context.employee.userId],
            {
              title: 'push.availability_requested.title',
              body: 'push.availability_requested.body',
              args: { organizationName },
              path,
              tag: `availability-requested:${employeeId}`,
              ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
            },
          );
          if (pushed) return;
          await this.mails.sendShiftsPublished({
            announcement: 'availability_requested',
            recipient: context.employee,
            organizationName,
            path,
          });
        } catch (error) {
          this.logger.error(error);
        }
      }),
    );
  }

  @OnEvent(ATTENDANCE_SHIFTS_PUBLISHED_EVENT, { async: true })
  async onShiftsPublished({
    organizationId,
    publisherUserId,
    shifts,
  }: AttendanceShiftsPublishedEvent) {
    await Promise.all(
      [...groupBy(shifts, ({ employeeId }) => employeeId)].map(
        ([employeeId, employeeShifts]) =>
          this.announceShifts(
            organizationId,
            employeeId,
            employeeShifts.map(({ startsAt }) => startsAt),
            {
              announcement: 'shifts_published',
              exceptUserId: publisherUserId,
              page: MY_SHIFTS_PAGE,
            },
          ),
      ),
    );
  }

  @OnEvent(ATTENDANCE_SHIFTS_CANCELLED_EVENT, { async: true })
  async onShiftsCancelled({
    organizationId,
    cancelledByUserId,
    shifts,
  }: AttendanceShiftsCancelledEvent) {
    await Promise.all(
      [...groupBy(shifts, ({ employeeId }) => employeeId)].map(
        ([employeeId, employeeShifts]) => {
          const sorted = [...employeeShifts].sort(
            (a, b) => a.startsAt.getTime() - b.startsAt.getTime(),
          );
          const [first, last] = [sorted[0], sorted.at(-1)!];
          return this.announceShiftChange(
            organizationId,
            employeeId,
            cancelledByUserId,
            {
              announcement: 'shifts_cancelled',
              period: (lang) =>
                sorted.length === 1
                  ? formatPeriod(lang, first.startsAt, first.endsAt)
                  : formatDateRange(lang, first.startsAt, last.startsAt),
              shiftCount: String(sorted.length),
              tag: `shifts-cancelled:${employeeId}:${first.startsAt.toISOString()}`,
            },
          );
        },
      ),
    );
  }

  @OnEvent(ATTENDANCE_SHIFT_RESCHEDULED_EVENT, { async: true })
  async onShiftRescheduled({
    organizationId,
    rescheduledByUserId,
    employeeId,
    startsAt,
    endsAt,
    previous,
  }: AttendanceShiftRescheduledEvent) {
    await this.announceShiftChange(
      organizationId,
      employeeId,
      rescheduledByUserId,
      {
        announcement: 'shift_rescheduled',
        period: (lang) => formatPeriod(lang, startsAt, endsAt),
        previousPeriod: (lang) =>
          formatPeriod(lang, previous.startsAt, previous.endsAt),
        tag: `shift-rescheduled:${employeeId}:${startsAt.toISOString()}`,
      },
    );
  }

  private async announceShiftChange(
    organizationId: string,
    employeeId: string,
    changedByUserId: string,
    {
      announcement,
      period,
      previousPeriod,
      shiftCount = '1',
      tag,
    }: {
      announcement: 'shift_rescheduled' | 'shifts_cancelled';
      period: (lang: Language) => string;
      previousPeriod?: (lang: Language) => string;
      shiftCount?: string;
      tag: string;
    },
  ) {
    try {
      const context = await this.context(organizationId, employeeId);
      if (
        !context?.employee.mailable ||
        context.employee.userId === changedByUserId
      )
        return;
      const localizedArgs = (lang: Language) => ({
        period: period(lang),
        ...(previousPeriod && { previousPeriod: previousPeriod(lang) }),
      });
      const path = `${MY_SHIFTS_PAGE}?organization=${context.store.slug}`;
      const pushed = await this.notifications.pushToAdminUsers(
        [context.employee.userId],
        {
          title: `push.${announcement}.title`,
          body: `push.${announcement}.body`,
          args: { organizationName: context.store.name, shiftCount },
          localizedArgs,
          path,
          tag,
          ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
        },
      );
      if (pushed) return;
      await this.mails.sendShiftsPublished({
        announcement,
        recipient: context.employee,
        organizationName: context.store.name,
        path,
        shiftCount,
        ...localizedArgs(context.employee.lang),
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  private async announceShifts(
    organizationId: string,
    employeeId: string,
    shiftStarts: Date[],
    {
      announcement,
      exceptUserId,
      page,
    }: {
      announcement: 'open_shifts_available' | 'shifts_published';
      exceptUserId?: string;
      page: string;
    },
  ) {
    try {
      const context = await this.context(organizationId, employeeId);
      if (
        !context?.employee.mailable ||
        context.employee.userId === exceptUserId
      )
        return;
      const starts = [...shiftStarts].sort((a, b) => a.getTime() - b.getTime());
      const [firstDate, lastDate] = [starts[0], starts.at(-1)!];
      const shiftCount = String(starts.length);
      const path = `${page}?organization=${context.store.slug}`;
      const message =
        announcement === 'shifts_published'
          ? 'attendance_shifts_published'
          : announcement;
      const pushed = await this.notifications.pushToAdminUsers(
        [context.employee.userId],
        {
          title: `push.${message}.title`,
          body: `push.${message}.body`,
          args: { organizationName: context.store.name, shiftCount },
          localizedArgs: (lang) => ({
            period: formatDateRange(lang, firstDate, lastDate),
          }),
          path,
          tag: `${message.replaceAll('_', '-')}:${employeeId}:${firstDate.toISOString()}`,
          ttlSeconds: REQUEST_PUSH_TTL_SECONDS,
        },
      );
      if (pushed) return;
      await this.mails.sendShiftsPublished({
        announcement,
        recipient: context.employee,
        organizationName: context.store.name,
        path,
        period: formatDateRange(context.employee.lang, firstDate, lastDate),
        shiftCount,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  async notifyFoodHygieneDigest(now = new Date()): Promise<number> {
    const due: SQL[] = [healthCheckStatusSql, hygieneTrainingStatusSql];
    const employees = await this.db
      .select({
        organizationId: attendanceEmployee.organizationId,
        name: user.name,
        email: user.email,
        healthCheckStatus: healthCheckStatusSql,
        hygieneTrainingStatus: hygieneTrainingStatusSql,
        missedYears: hygieneTrainingMissedYearsSql,
      })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .innerJoin(
        member,
        and(
          eq(member.organizationId, attendanceEmployee.organizationId),
          eq(member.userId, attendanceEmployee.userId),
        ),
      )
      .innerJoin(
        organization,
        eq(organization.id, attendanceEmployee.organizationId),
      )
      .where(
        and(
          isNull(organization.closedAt),
          or(...due.map((status) => inArray(status, ['expiring', 'invalid']))),
        ),
      )
      .orderBy(asc(user.name), asc(attendanceEmployee.id));
    if (!employees.length) return 0;

    const members = await findStoreMembers(
      this.db,
      employees.map(({ organizationId }) => organizationId),
      now,
    );

    let notified = 0;
    for (const { role, storeName, storeSlug, ...recipient } of members) {
      if (!isAuthorized(role, { employee: ['read'] })) continue;
      const ofStore = employees.filter(
        ({ organizationId }) => organizationId === recipient.organizationId,
      );
      const linesOf = (
        field: 'healthCheckStatus' | 'hygieneTrainingStatus',
        status: FoodHygieneStatus,
      ) =>
        ofStore
          .filter((employee) => employee[field] === status)
          .map(({ name, email }) => ({ name, email }));

      try {
        await this.mails.sendFoodHygieneDigest({
          recipient,
          organizationName: storeName,
          path: `${EMPLOYEES_PAGE}?${new URLSearchParams({ organization: storeSlug })}`,
          count: ofStore.length,
          healthCheckInvalid: linesOf('healthCheckStatus', 'invalid'),
          healthCheckExpiring: linesOf('healthCheckStatus', 'expiring'),
          hygieneTrainingInvalid: linesOf('hygieneTrainingStatus', 'invalid'),
          hygieneTrainingExpiring: linesOf('hygieneTrainingStatus', 'expiring'),
          missedYears: ofStore.flatMap(({ name, email, missedYears }) =>
            missedYears.map((year) => ({ name, email, ...year })),
          ),
        });
        notified += 1;
      } catch (error) {
        this.logger.error(error);
      }
    }

    return notified;
  }
}
