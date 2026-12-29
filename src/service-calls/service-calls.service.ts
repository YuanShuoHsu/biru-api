import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import { and, asc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';

import { CRON_ENABLED } from '../common/constants/cron.js';
import { DAY_MS } from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import {
  findSpecialHoursByOrganization,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { diningTable } from '../db/schema/dining-tables.js';
import {
  organization,
  organizationQrSecret,
} from '../db/schema/organizations.js';
import {
  SERVICE_CALL_ACTIVE_STATUSES,
  serviceCall,
  type ServiceCallActiveStatus,
  type ServiceCallType,
} from '../db/schema/service-calls.js';
import { storeLayout } from '../db/schema/store-layout.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  SERVICE_CALL_CREATED_EVENT,
  SERVICE_CALL_UPDATED_EVENT,
  type ServiceCallCreatedEvent,
  type ServiceCallUpdatedEvent,
} from '../events/service-call.event.js';
import { verifyOrderQrSession } from '../orders/order-qr-token.js';

import type {
  ServiceCallResponseDto,
  TableServiceCallsResponseDto,
} from './dto/service-call.dto.js';
import { conflictError, notFoundError } from './service-call-errors.js';

const COOLDOWN_MS = 60_000;
const ACCEPTED_TTL_MS = 30 * 60_000;

const isActive = () =>
  inArray(serviceCall.status, [...SERVICE_CALL_ACTIVE_STATUSES]);

@Injectable()
export class ServiceCallsService {
  private readonly logger = new Logger(ServiceCallsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async findForTable(
    organizationSlug: string,
    qrSessionValue: string | undefined,
    now = new Date(),
  ): Promise<TableServiceCallsResponseDto> {
    const { id, isOpen, tableNumber } = await this.scannedTable(
      organizationSlug,
      qrSessionValue,
      now,
    );

    return { calls: await this.activeCallsOf(id), isOpen, tableNumber };
  }

  async create(
    organizationSlug: string,
    qrSessionValue: string | undefined,
    type: ServiceCallType,
    now = new Date(),
  ): Promise<TableServiceCallsResponseDto> {
    const { id, isOpen, organizationId, tableNumber } = await this.scannedTable(
      organizationSlug,
      qrSessionValue,
      now,
    );
    if (!isOpen) throw conflictError('serviceCallStoreClosed');

    const recentlyCompleted = await this.db.query.serviceCall.findFirst({
      where: and(
        eq(serviceCall.diningTableId, id),
        eq(serviceCall.type, type),
        eq(serviceCall.status, 'completed'),
        gt(serviceCall.endedAt, new Date(now.getTime() - COOLDOWN_MS)),
      ),
      columns: { id: true },
    });
    if (recentlyCompleted) throw conflictError('serviceCallCooldown');

    const [created] = await this.db
      .insert(serviceCall)
      .values({
        createdAt: now,
        diningTableId: id,
        id: randomUUID(),
        organizationId,
        type,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: serviceCall.id });

    if (created) {
      this.eventEmitter.emit(SERVICE_CALL_CREATED_EVENT, {
        organizationId,
        serviceCallId: created.id,
        tableNumber,
        type,
      } satisfies ServiceCallCreatedEvent);
      this.emitUpdated({ organizationId, tableNumber });
    }

    return { calls: await this.activeCallsOf(id), isOpen, tableNumber };
  }

  async findActive(organizationId: string): Promise<ServiceCallResponseDto[]> {
    const [calls, layout] = await Promise.all([
      this.db
        .select({
          acceptedAt: serviceCall.acceptedAt,
          acceptedByEmail: user.email,
          acceptedByName: user.name,
          createdAt: serviceCall.createdAt,
          id: serviceCall.id,
          status: sql<ServiceCallActiveStatus>`${serviceCall.status}`,
          tableNumber: diningTable.tableNumber,
          type: serviceCall.type,
        })
        .from(serviceCall)
        .innerJoin(diningTable, eq(diningTable.id, serviceCall.diningTableId))
        .leftJoin(user, eq(user.id, serviceCall.acceptedBy))
        .where(and(eq(serviceCall.organizationId, organizationId), isActive()))
        .orderBy(asc(serviceCall.createdAt), asc(serviceCall.id)),
      this.db.query.storeLayout.findFirst({
        where: eq(storeLayout.organizationId, organizationId),
        columns: { data: true },
      }),
    ]);
    const floors = new Map(
      layout?.data.items.map(({ floor, tableNumber }) => [tableNumber, floor]),
    );

    return calls.map((call) => ({
      ...call,
      floor: floors.get(call.tableNumber) ?? null,
    }));
  }

  async accept(
    organizationId: string,
    id: string,
    userId: string,
    now = new Date(),
  ): Promise<void> {
    const [accepted] = await this.db
      .update(serviceCall)
      .set({
        acceptedAt: now,
        acceptedBy: userId,
        status: 'accepted',
        updatedAt: now,
      })
      .where(
        and(
          eq(serviceCall.id, id),
          eq(serviceCall.organizationId, organizationId),
          eq(serviceCall.status, 'pending'),
        ),
      )
      .returning({ diningTableId: serviceCall.diningTableId });
    if (accepted) return this.emitUpdatedTables([accepted.diningTableId]);

    const found = await this.findOne(organizationId, id);
    if (found.status !== 'accepted') throw conflictError('serviceCallEnded');
    if (found.acceptedBy !== userId)
      throw conflictError('serviceCallAlreadyAccepted');
  }

  async complete(
    organizationId: string,
    id: string,
    userId: string,
    now = new Date(),
  ): Promise<void> {
    const [completed] = await this.db
      .update(serviceCall)
      .set({
        acceptedAt: sql`coalesce(${serviceCall.acceptedAt}, ${now.toISOString()}::timestamp)`,
        acceptedBy: sql`coalesce(${serviceCall.acceptedBy}, ${userId})`,
        endedAt: now,
        status: 'completed',
        updatedAt: now,
      })
      .where(
        and(
          eq(serviceCall.id, id),
          eq(serviceCall.organizationId, organizationId),
          isActive(),
        ),
      )
      .returning({ diningTableId: serviceCall.diningTableId });
    if (completed) return this.emitUpdatedTables([completed.diningTableId]);

    const found = await this.findOne(organizationId, id);
    if (found.status !== 'completed') throw conflictError('serviceCallEnded');
  }

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !CRON_ENABLED })
  async handleExpiryCron(): Promise<void> {
    try {
      const expired = await this.expireStale();

      if (expired) this.logger.log(`結束 ${expired} 筆逾時的桌邊呼叫`);
    } catch (error) {
      this.logger.error('結束逾時的桌邊呼叫失敗', error);
    }
  }

  // 店員忘記按完成時也要結束，否則同一桌的下一組客人不能呼叫
  async expireStale(now = new Date()): Promise<number> {
    const organizations = await this.db
      .selectDistinct({
        closedAt: organization.closedAt,
        id: organization.id,
        openingHours: organization.openingHours,
      })
      .from(serviceCall)
      .innerJoin(organization, eq(organization.id, serviceCall.organizationId))
      .where(isActive());
    if (!organizations.length) return 0;

    const open = await this.openIds(organizations, now);
    const closedIds = organizations
      .map(({ id }) => id)
      .filter((id) => !open.has(id));

    const expired = await this.db
      .update(serviceCall)
      .set({ endedAt: now, status: 'expired', updatedAt: now })
      .where(
        and(
          isActive(),
          or(
            inArray(serviceCall.organizationId, closedIds),
            and(
              eq(serviceCall.status, 'accepted'),
              lte(
                serviceCall.acceptedAt,
                new Date(now.getTime() - ACCEPTED_TTL_MS),
              ),
            ),
          ),
        ),
      )
      .returning({ diningTableId: serviceCall.diningTableId });
    if (expired.length)
      await this.emitUpdatedTables(
        expired.map(({ diningTableId }) => diningTableId),
      );

    return expired.length;
  }

  private async scannedTable(
    organizationSlug: string,
    qrSessionValue: string | undefined,
    now: Date,
  ) {
    const [store] = await this.db
      .select({
        closedAt: organization.closedAt,
        id: organization.id,
        openingHours: organization.openingHours,
        secret: organizationQrSecret.secret,
      })
      .from(organization)
      .innerJoin(
        organizationQrSecret,
        eq(organizationQrSecret.organizationId, organization.id),
      )
      .where(eq(organization.slug, organizationSlug));
    if (!store) throw organizationNotFoundError();

    const session = verifyOrderQrSession(
      store.id,
      store.secret,
      qrSessionValue,
    );
    const table =
      session?.mode === 'dineIn' && session.tableNumber
        ? await this.db.query.diningTable.findFirst({
            where: and(
              eq(diningTable.organizationId, store.id),
              eq(diningTable.tableNumber, session.tableNumber),
            ),
            columns: { id: true, tableNumber: true },
          })
        : undefined;
    if (!table) throw notFoundError('serviceCallTableRequired');

    return {
      ...table,
      isOpen: (await this.openIds([store], now)).has(store.id),
      organizationId: store.id,
    };
  }

  private async openIds(
    organizations: {
      closedAt: Date | null;
      id: string;
      openingHours: string | null;
    }[],
    now: Date,
  ): Promise<Set<string>> {
    const specialHours = await findSpecialHoursByOrganization(
      this.db,
      organizations.map(({ id }) => id),
      new Date(now.getTime() - DAY_MS),
      new Date(now.getTime() + DAY_MS),
    );

    return new Set(
      organizations
        .filter(
          ({ closedAt, id, openingHours }) =>
            !closedAt &&
            openingCalendar(openingHours, specialHours.get(id) ?? []).isOpenAt(
              now,
            ),
        )
        .map(({ id }) => id),
    );
  }

  private activeCallsOf(diningTableId: string) {
    return this.db
      .select({
        status: sql<ServiceCallActiveStatus>`${serviceCall.status}`,
        type: serviceCall.type,
      })
      .from(serviceCall)
      .where(and(eq(serviceCall.diningTableId, diningTableId), isActive()))
      .orderBy(asc(serviceCall.type));
  }

  private async findOne(organizationId: string, id: string) {
    const found = await this.db.query.serviceCall.findFirst({
      where: and(
        eq(serviceCall.id, id),
        eq(serviceCall.organizationId, organizationId),
      ),
      columns: { acceptedBy: true, status: true },
    });
    if (!found) throw notFoundError('serviceCallNotFound');

    return found;
  }

  private async emitUpdatedTables(diningTableIds: string[]): Promise<void> {
    const tables = await this.db
      .select({
        organizationId: diningTable.organizationId,
        tableNumber: diningTable.tableNumber,
      })
      .from(diningTable)
      .where(inArray(diningTable.id, diningTableIds));

    for (const table of tables) this.emitUpdated(table);
  }

  private emitUpdated(event: ServiceCallUpdatedEvent): void {
    this.eventEmitter.emit(SERVICE_CALL_UPDATED_EVENT, event);
  }
}
