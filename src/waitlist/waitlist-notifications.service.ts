import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  and,
  count,
  eq,
  exists,
  gte,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  organization,
  organizationSpecialHours,
} from '../db/schema/organizations.js';
import { pushSubscription, pushSubscriptionTarget } from '../db/schema/push.js';
import { user } from '../db/schema/users.js';
import { waitlistTicket } from '../db/schema/waitlist.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  WAITLIST_UPDATED_EVENT,
  type WaitlistUpdatedEvent,
} from '../events/waitlist-updated.event.js';
import { MailsService } from '../mails/mails.service.js';
import {
  NotificationsService,
  type PushAction,
} from '../push/notifications.service.js';

import {
  CALLED_HOLD_MINUTES,
  formatTicketNumber,
  getHoldUntil,
  NEAR_TURN_AHEAD_COUNT,
  NEAR_TURN_ASK_TTL_MINUTES,
} from './waitlist-rules.js';
import { waitingAheadOf } from './waitlist.service.js';

const ticketActions = (ticketPath: string): PushAction[] =>
  (['confirm', 'cancel'] as const).map((action) => ({
    action,
    title: `push.waitlist_actions.${action}`,
    path: `${ticketPath}?${new URLSearchParams({ action })}`,
  }));

@Injectable()
export class WaitlistNotificationsService {
  private readonly logger = new Logger(WaitlistNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
    private readonly notifications: NotificationsService,
  ) {}

  private async findNotice(ticketId: string) {
    const [found] = await this.db
      .select({
        calledAt: waitlistTicket.calledAt,
        cancelReason: waitlistTicket.cancelReason,
        confirmedAt: waitlistTicket.confirmedAt,
        email: waitlistTicket.email,
        id: waitlistTicket.id,
        locale: waitlistTicket.locale,
        number: waitlistTicket.number,
        organizationId: waitlistTicket.organizationId,
        organizationName: organization.name,
        organizationSlug: organization.slug,
        partySize: waitlistTicket.partySize,
        prefix: waitlistTicket.prefix,
        serviceDate: waitlistTicket.serviceDate,
        status: waitlistTicket.status,
        userLang: user.lang,
      })
      .from(waitlistTicket)
      .innerJoin(
        organization,
        eq(organization.id, waitlistTicket.organizationId),
      )
      .leftJoin(
        user,
        and(
          eq(user.email, sql`lower(${waitlistTicket.email})`),
          eq(user.emailVerified, true),
        ),
      )
      .where(eq(waitlistTicket.id, ticketId));
    return found;
  }

  @OnEvent(WAITLIST_UPDATED_EVENT, { async: true })
  async askNearTurn({ organizationId }: WaitlistUpdatedEvent) {
    try {
      const candidate = alias(waitlistTicket, 'candidate');
      const nearTurn = await this.db
        .select({ id: candidate.id })
        .from(candidate)
        .where(
          and(
            eq(candidate.organizationId, organizationId),
            eq(candidate.status, 'waiting'),
            isNull(candidate.askedAt),
            isNull(candidate.confirmedAt),
            or(
              isNotNull(candidate.email),
              exists(
                this.db
                  .select({ id: pushSubscriptionTarget.id })
                  .from(pushSubscriptionTarget)
                  .innerJoin(
                    pushSubscription,
                    eq(
                      pushSubscription.id,
                      pushSubscriptionTarget.subscriptionId,
                    ),
                  )
                  .where(
                    and(
                      eq(pushSubscription.app, 'storefront'),
                      eq(pushSubscriptionTarget.waitlistTicketId, candidate.id),
                    ),
                  ),
              ),
            ),
            lte(
              sql`(${this.db
                .select({ value: count() })
                .from(waitlistTicket)
                .where(waitingAheadOf(candidate))})`,
              NEAR_TURN_AHEAD_COUNT,
            ),
          ),
        );

      for (const { id } of nearTurn) {
        const [claimed] = await this.db
          .update(waitlistTicket)
          .set({ askedAt: new Date() })
          .where(
            and(
              eq(waitlistTicket.id, id),
              eq(waitlistTicket.status, 'waiting'),
              isNull(waitlistTicket.askedAt),
            ),
          )
          .returning({ id: waitlistTicket.id });
        const found = claimed && (await this.findNotice(id));
        if (!found) continue;

        const { email } = found;
        const path = `/waitlist/${found.organizationSlug}/${found.id}`;
        const ticketNumber = formatTicketNumber(found.prefix, found.number);
        await this.notifications.notify(
          { waitlistTicketId: found.id },
          {
            push: {
              title: 'push.waitlist_asked.title',
              body: 'push.waitlist_asked.body',
              args: { organizationName: found.organizationName, ticketNumber },
              path,
              tag: `${found.id}:asked`,
              ttlSeconds: NEAR_TURN_ASK_TTL_MINUTES * 60,
              actions: ticketActions(path),
            },
            email: email
              ? () =>
                  this.mails.sendWaitlistNotification({
                    email,
                    holdUntil: null,
                    kind: 'asked',
                    lang: found.userLang ?? found.locale,
                    organizationName: found.organizationName,
                    partySize: found.partySize,
                    path,
                    ticketNumber,
                  })
              : null,
          },
        );
      }
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(WAITLIST_UPDATED_EVENT, { async: true })
  async onUpdated({ ticket }: WaitlistUpdatedEvent) {
    if (
      ticket?.status !== 'waiting' &&
      ticket?.status !== 'called' &&
      ticket?.status !== 'cancelled'
    )
      return;

    try {
      const found = await this.findNotice(ticket.id);
      if (!found) return;

      const storeClosed = ticket.status === 'cancelled';
      if (storeClosed && found.cancelReason !== 'storeClosed') return;

      const { email } = found;
      const kind = storeClosed
        ? 'cancelled'
        : ticket.status === 'waiting'
          ? 'joined'
          : 'called';
      const path = `/waitlist/${found.organizationSlug}/${found.id}`;
      const ticketNumber = formatTicketNumber(found.prefix, found.number);
      const sendMail = email
        ? async () =>
            this.mails.sendWaitlistNotification({
              email,
              holdUntil: getHoldUntil(found),
              kind,
              lang: found.userLang ?? found.locale,
              note: storeClosed
                ? (
                    await this.db.query.organizationSpecialHours.findFirst({
                      where: and(
                        eq(
                          organizationSpecialHours.organizationId,
                          found.organizationId,
                        ),
                        lte(
                          organizationSpecialHours.validFrom,
                          found.serviceDate,
                        ),
                        gte(
                          organizationSpecialHours.validThrough,
                          found.serviceDate,
                        ),
                      ),
                      columns: { note: true },
                    })
                  )?.note
                : null,
              organizationName: found.organizationName,
              partySize: found.partySize,
              path,
              ticketNumber,
            })
        : null;

      if (kind === 'cancelled') {
        await sendMail?.();
        return;
      }

      await this.notifications.notify(
        { waitlistTicketId: found.id },
        {
          push:
            kind === 'called'
              ? {
                  title: 'push.waitlist_called.title',
                  body: 'push.waitlist_called.body',
                  args: {
                    organizationName: found.organizationName,
                    ticketNumber,
                  },
                  path,
                  tag: `${found.id}:${found.calledAt?.toISOString()}`,
                  ttlSeconds: CALLED_HOLD_MINUTES * 60,
                  actions: ticketActions(path),
                }
              : null,
          email: sendMail,
        },
      );
    } catch (error) {
      this.logger.error(error);
    }
  }
}
