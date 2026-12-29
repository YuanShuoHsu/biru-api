import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { and, eq } from 'drizzle-orm';

import { DAY_MS } from '../common/constants/timezone.js';
import { specialHoursOn } from '../common/utils/opening-hours.js';
import { findSpecialHours } from '../common/utils/organizations.js';
import {
  type ReservationStatus,
  reservation,
} from '../db/schema/reservations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  RESERVATION_UPDATED_EVENT,
  type ReservationChange,
  type ReservationUpdatedEvent,
} from '../events/reservation-updated.event.js';
import { MailsService } from '../mails/mails.service.js';

import { heldUntil } from './reservation-rules.js';
import { ReservationsService } from './reservations.service.js';

type NoticeKind =
  | 'booked'
  | 'cancelled'
  | 'noShow'
  | 'noShowCorrected'
  | 'reminded'
  | 'rescheduled';

const NOTICE_KINDS: Partial<Record<ReservationChange, NoticeKind>> = {
  booked: 'booked',
  cancelled: 'cancelled',
  moved: 'rescheduled',
  noShow: 'noShow',
  noShowCorrected: 'noShowCorrected',
  rescheduled: 'rescheduled',
};

const NOTICE_STATUSES: Record<NoticeKind, ReservationStatus> = {
  booked: 'booked',
  cancelled: 'cancelled',
  noShow: 'noShow',
  noShowCorrected: 'seated',
  reminded: 'booked',
  rescheduled: 'booked',
};

@Injectable()
export class ReservationNotificationsService {
  private readonly logger = new Logger(ReservationNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly reservationsService: ReservationsService,
  ) {}

  private async send(reservationId: string, kind: NoticeKind): Promise<void> {
    const found = await this.db.query.reservation.findFirst({
      where: and(
        eq(reservation.id, reservationId),
        eq(reservation.status, NOTICE_STATUSES[kind]),
      ),
      with: {
        organization: { columns: { name: true, slug: true } },
        tables: { columns: { tableNumber: true } },
        user: { columns: { email: true, lang: true } },
      },
    });
    if (!found) return;

    const { cancelReason, organization, organizationId, startAt, user } = found;

    await this.mails.sendReservationNotification({
      cancelReason,
      email: user.email,
      endAt: found.endAt,
      heldUntil: heldUntil(startAt),
      kind,
      lang: user.lang,
      organizationName: organization.name,
      partySize: found.partySize,
      path: `/reservations/${organization.slug}/${found.id}`,
      penalty:
        kind === 'noShowCorrected'
          ? {
              points: 0,
              ...(await this.reservationsService.findNoShowRecord(
                found.userId,
              )),
            }
          : await this.reservationsService.findPenalty(found.userId, found.id),
      startAt,
      storeNote:
        cancelReason === 'storeClosed'
          ? (specialHoursOn(
              await findSpecialHours(
                this.db,
                organizationId,
                new Date(startAt.getTime() - DAY_MS),
                startAt,
              ),
              found.serviceDate,
            )[0]?.note ?? null)
          : null,
      tableNumbers: found.tables
        .map(({ tableNumber }) => tableNumber)
        .toSorted((a, b) => a - b),
    });
  }

  @OnEvent(RESERVATION_UPDATED_EVENT, { async: true })
  async onUpdated({
    change,
    reservationId,
  }: ReservationUpdatedEvent): Promise<void> {
    const kind = NOTICE_KINDS[change];
    if (!kind) return;

    try {
      await this.send(reservationId, kind);
    } catch (error) {
      this.logger.error(error);
    }
  }

  async remindDue(): Promise<number> {
    const ids = await this.reservationsService.claimDueReminders();
    for (const id of ids)
      await this.send(id, 'reminded').catch((error: unknown) =>
        this.logger.error(error),
      );

    return ids.length;
  }
}
