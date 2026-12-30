import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { and, desc, eq, gt, gte, inArray, isNull, lte, sql } from 'drizzle-orm';

import { isAuthorized, type PermissionRequest } from '../auth/permissions.js';
import { BRAND_SCOPE_NAME } from '../common/constants/brand-scope.js';
import { DAY_MS, platformClock } from '../common/constants/timezone.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import { findSpecialHoursByOrganization } from '../common/utils/organizations.js';
import { notBanned } from '../common/utils/users.js';
import {
  type AttendanceEventAction,
  attendanceEmployee,
  attendanceEvent,
  attendanceShift,
} from '../db/schema/attendance.js';
import { order } from '../db/schema/orders.js';
import {
  member,
  type MemberRole,
  organization,
} from '../db/schema/organizations.js';
import {
  inventoryTransfer,
  inventoryTransferItem,
} from '../db/schema/inventory.js';
import { diningTable } from '../db/schema/dining-tables.js';
import { printer } from '../db/schema/printers.js';
import { serviceCall } from '../db/schema/service-calls.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  CUSTOMER_MILESTONE_EVENT,
  type CustomerMilestoneEvent,
  type CustomerMilestoneNotice,
} from '../events/customer-milestone.event.js';
import { EventsGateway } from '../events/events.gateway.js';
import {
  INVENTORY_TRANSFER_EVENT,
  type InventoryTransferEvent,
} from '../events/inventory-transfer.event.js';
import {
  LOW_STOCK_REACHED_EVENT,
  type LowStockReachedEvent,
} from '../events/low-stock-reached.event.js';
import {
  ORDER_STATUS_UPDATED_EVENT,
  type OrderStatusUpdatedEvent,
} from '../events/order-status-updated.event.js';
import {
  RESERVATION_SLIP_VOIDED_EVENT,
  type ReservationSlipVoidedEvent,
} from '../events/reservation-slip-voided.event.js';
import {
  SERVICE_CALL_CREATED_EVENT,
  type ServiceCallCreatedEvent,
} from '../events/service-call.event.js';
import { localize } from '../menus/menus-public.service.js';
import { PrintersService } from '../printers/printers.service.js';
import { AdminReservationsService } from '../reservations/admin-reservations.service.js';
import { TABLE_IN_USE_NOTICE_MINUTES } from '../reservations/reservation-rules.js';

import {
  NotificationsService,
  type PushMessage,
} from './notifications.service.js';

const UNATTENDED_AFTER_MS = 60_000;
const UNATTENDED_LOOKBACK_MS = 15 * 60_000;
const SERVICE_CALL_REMIND_AFTER_MS = 3 * 60_000;
const SERVICE_CALL_PUSH_TTL_SECONDS = 10 * 60;
const STAFF_PUSH_TTL_SECONDS = 60 * 60;
const ON_SHIFT_ACTIONS: AttendanceEventAction[] = ['clockIn', 'breakEnd'];
const ON_SHIFT_GRACE_MS = 30 * 60_000;
const PRINTER_OPENING_GRACE_MS = 15 * 60_000;
const MANAGER_ROLES: MemberRole[] = ['owner', 'admin'];

type Audience = 'onShift' | 'managers' | 'onShiftAndManagers';

const organizationQuery = (slug: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ organization: slug, ...extra }).toString();

@Injectable()
export class StaffNotificationsService {
  private readonly logger = new Logger(StaffNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventsGateway: EventsGateway,
    private readonly notifications: NotificationsService,
    private readonly printersService: PrintersService,
    private readonly adminReservationsService: AdminReservationsService,
  ) {}

  async notifyUnattendedOrders(now = new Date()): Promise<number> {
    const due = await this.db
      .select({ id: order.id, organizationId: order.sellerId })
      .from(order)
      .where(
        and(
          eq(order.orderStatus, 'OrderProcessing'),
          isNull(order.unattendedNotifiedAt),
          gte(order.firedAt, new Date(now.getTime() - UNATTENDED_LOOKBACK_MS)),
          lte(order.firedAt, new Date(now.getTime() - UNATTENDED_AFTER_MS)),
        ),
      );
    const unwatched = due.filter(
      ({ organizationId }) =>
        !this.eventsGateway.isOrdersBoardWatched(organizationId),
    );
    if (!unwatched.length) return 0;

    const claimed = await this.db
      .update(order)
      .set({ unattendedNotifiedAt: now, updatedAt: sql`${order.updatedAt}` })
      .where(
        and(
          inArray(
            order.id,
            unwatched.map(({ id }) => id),
          ),
          eq(order.orderStatus, 'OrderProcessing'),
          isNull(order.unattendedNotifiedAt),
        ),
      )
      .returning({
        id: order.id,
        orderNumber: order.orderNumber,
        organizationId: order.sellerId,
      });

    const organizations = await this.organizationsById(
      claimed.map(({ organizationId }) => organizationId),
    );
    for (const { id, orderNumber, organizationId } of claimed) {
      const { name, slug } = organizations.get(organizationId)!;
      await this.push(organizationId, 'onShift', {
        title: 'push.staff_order_unattended.title',
        body: 'push.staff_order_unattended.body',
        args: { orderNumber, organizationName: name },
        path: `/orders/board?${organizationQuery(slug)}`,
        tag: `order-unattended:${id}`,
        ttlSeconds: STAFF_PUSH_TTL_SECONDS,
      }).catch((error: unknown) => this.logger.error(error));
    }

    return claimed.length;
  }

  async notifyOfflinePrinters(now = new Date()): Promise<number> {
    await this.db
      .update(printer)
      .set({ offlineNotifiedAt: null, updatedAt: sql`${printer.updatedAt}` })
      .where(gt(printer.lastSeenAt, printer.offlineNotifiedAt));

    const offline = (await this.printersService.listOffline()).filter(
      ({ lastSeenAt, offlineNotifiedAt }) => lastSeenAt && !offlineNotifiedAt,
    );
    if (!offline.length) return 0;

    const open = await this.openOrganizations(
      offline.map(({ organizationId }) => organizationId),
      now,
    );
    const due = offline.filter(({ organizationId }) =>
      open.has(organizationId),
    );
    if (!due.length) return 0;

    const claimed = await this.db
      .update(printer)
      .set({ offlineNotifiedAt: now, updatedAt: sql`${printer.updatedAt}` })
      .where(
        and(
          inArray(
            printer.id,
            due.map(({ id }) => id),
          ),
          isNull(printer.offlineNotifiedAt),
        ),
      )
      .returning({
        id: printer.id,
        organizationId: printer.organizationId,
        purpose: printer.purpose,
      });

    for (const { id, organizationId, purpose } of claimed) {
      const key =
        purpose === 'label'
          ? 'staff_label_printer_offline'
          : 'staff_printer_offline';
      const { name, slug } = open.get(organizationId)!;
      await this.push(organizationId, 'onShift', {
        title: `push.${key}.title`,
        body: `push.${key}.body`,
        args: { organizationName: name },
        path: `/orders/board?${organizationQuery(slug)}`,
        tag: `printer-offline:${id}`,
        ttlSeconds: STAFF_PUSH_TTL_SECONDS,
      }).catch((error: unknown) => this.logger.error(error));
    }

    return claimed.length;
  }

  async notifyReservedTablesInUse(): Promise<number> {
    const inUse = await this.adminReservationsService.claimTablesInUse();
    const organizations = await this.organizationsById(
      inUse.map(({ organizationId }) => organizationId),
    );

    for (const { id, organizationId, startAt, tableNumbers } of inUse) {
      const { name, slug } = organizations.get(organizationId)!;
      await this.push(
        organizationId,
        'onShift',
        {
          title: 'push.staff_reservation_table_in_use.title',
          body: 'push.staff_reservation_table_in_use.body',
          args: {
            organizationName: name,
            tableNumbers: tableNumbers.join('＋'),
            time: platformClock(startAt),
          },
          path: `/reservations?${organizationQuery(slug)}`,
          tag: `reservation-table-in-use:${id}`,
          ttlSeconds: TABLE_IN_USE_NOTICE_MINUTES * 60,
        },
        { reservation: ['read'] },
      ).catch((error: unknown) => this.logger.error(error));
    }

    return inUse.length;
  }

  @OnEvent(SERVICE_CALL_CREATED_EVENT, { async: true })
  async onServiceCallCreated(event: ServiceCallCreatedEvent): Promise<void> {
    try {
      await this.pushServiceCall(event, 'service-call');
    } catch (error) {
      this.logger.error(error);
    }
  }

  async notifyUnansweredServiceCalls(now = new Date()): Promise<number> {
    const claimed = await this.db
      .update(serviceCall)
      .set({ remindedAt: now, updatedAt: sql`${serviceCall.updatedAt}` })
      .from(diningTable)
      .where(
        and(
          eq(diningTable.id, serviceCall.diningTableId),
          eq(serviceCall.status, 'pending'),
          isNull(serviceCall.remindedAt),
          lte(
            serviceCall.createdAt,
            new Date(now.getTime() - SERVICE_CALL_REMIND_AFTER_MS),
          ),
        ),
      )
      .returning({
        organizationId: serviceCall.organizationId,
        serviceCallId: serviceCall.id,
        tableNumber: diningTable.tableNumber,
        type: serviceCall.type,
      });

    for (const call of claimed)
      await this.pushServiceCall(call, 'service-call-reminder').catch(
        (error: unknown) => this.logger.error(error),
      );

    return claimed.length;
  }

  // 同一個 tag 的通知會安靜地取代前一則，所以再次提醒要換 tag
  // https://developer.mozilla.org/en-US/docs/Web/API/Notification/renotify
  private async pushServiceCall(
    {
      organizationId,
      serviceCallId,
      tableNumber,
      type,
    }: ServiceCallCreatedEvent,
    tagPrefix: 'service-call' | 'service-call-reminder',
  ): Promise<void> {
    const { name, slug } = (await this.organizationsById([organizationId])).get(
      organizationId,
    )!;
    const key =
      `staff_service_call_${type}${tagPrefix === 'service-call' ? '' : '_reminder'}` as const;
    await this.push(organizationId, 'onShift', {
      title: `push.${key}.title`,
      body: `push.${key}.body`,
      args: { organizationName: name, tableNumber: String(tableNumber) },
      path: `/orders/board?${organizationQuery(slug)}`,
      tag: `${tagPrefix}:${serviceCallId}`,
      ttlSeconds: SERVICE_CALL_PUSH_TTL_SECONDS,
    });
  }

  @OnEvent(RESERVATION_SLIP_VOIDED_EVENT, { async: true })
  async onReservationSlipVoided({
    organizationId,
    reservationId,
    startAt,
    tableNumbers,
  }: ReservationSlipVoidedEvent): Promise<void> {
    try {
      const { name, slug } = (
        await this.organizationsById([organizationId])
      ).get(organizationId)!;
      await this.push(
        organizationId,
        'onShift',
        {
          title: 'push.staff_reservation_slip_voided.title',
          body: 'push.staff_reservation_slip_voided.body',
          args: {
            organizationName: name,
            tableNumbers: tableNumbers.join('＋'),
            time: platformClock(startAt),
          },
          path: `/reservations?${organizationQuery(slug)}`,
          tag: `reservation-slip-voided:${reservationId}`,
          ttlSeconds: STAFF_PUSH_TTL_SECONDS,
        },
        { reservation: ['read'] },
      );
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(ORDER_STATUS_UPDATED_EVENT, { async: true })
  async onStatusUpdated({
    orderId,
    orderStatus,
    organizationId,
  }: OrderStatusUpdatedEvent) {
    if (orderStatus !== 'OrderProblem') return;

    try {
      const [found] = await this.db
        .select({
          confirmationNumber: order.confirmationNumber,
          orderNumber: order.orderNumber,
        })
        .from(order)
        .where(eq(order.id, orderId));
      const seller = (await this.organizationsById([organizationId])).get(
        organizationId,
      );
      if (!found || !seller) return;

      await this.push(organizationId, 'managers', {
        title: 'push.staff_order_problem.title',
        body: 'push.staff_order_problem.body',
        args: {
          orderNumber: found.orderNumber,
          organizationName: seller.name,
        },
        path: `/orders/list?${organizationQuery(seller.slug, { quickFilterValue: found.confirmationNumber ?? found.orderNumber })}`,
        tag: `order-problem:${orderId}`,
        ttlSeconds: STAFF_PUSH_TTL_SECONDS,
      });
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(LOW_STOCK_REACHED_EVENT, { async: true })
  async onLowStockReached({
    ingredients,
    organizationId,
  }: LowStockReachedEvent) {
    const oversold = ingredients.filter((ingredient) => ingredient.oversold);
    if (!oversold.length) return;

    try {
      const store = (await this.organizationsById([organizationId])).get(
        organizationId,
      );
      if (!store) return;

      await this.push(
        organizationId,
        'onShift',
        {
          title: 'push.staff_ingredient_oversold.title',
          body: 'push.staff_ingredient_oversold.body',
          args: { organizationName: store.name },
          localizedArgs: (lang) => ({
            ingredients: new Intl.ListFormat(lang, {
              type: 'conjunction',
            }).format(oversold.map(({ name }) => localize(name, lang) ?? '')),
          }),
          path: `/inventory/ingredients?${organizationQuery(store.slug)}`,
          tag: `ingredient-oversold:${randomUUID()}`,
          ttlSeconds: STAFF_PUSH_TTL_SECONDS,
        },
        { inventory: ['read'] },
      );
    } catch (error) {
      this.logger.error(error);
    }
  }

  @OnEvent(INVENTORY_TRANSFER_EVENT, { async: true })
  async onInventoryTransfer({
    ingredientName,
    kind,
    organizationId,
    transferId,
  }: InventoryTransferEvent): Promise<void> {
    try {
      const [transfer] = await this.db
        .select({
          fromOrganizationId: inventoryTransfer.fromOrganizationId,
          itemCount: this.db.$count(
            inventoryTransferItem,
            eq(inventoryTransferItem.transferId, inventoryTransfer.id),
          ),
          toOrganizationId: inventoryTransfer.toOrganizationId,
        })
        .from(inventoryTransfer)
        .where(eq(inventoryTransfer.id, transferId));
      const { fromOrganizationId, itemCount, toOrganizationId } = transfer;
      const organizations = await this.organizationsById([
        fromOrganizationId,
        toOrganizationId,
      ]);
      const { name, slug } = organizations.get(organizationId)!;
      const other = organizations.get(
        organizationId === toOrganizationId
          ? fromOrganizationId
          : toOrganizationId,
      )!;

      await this.push(
        organizationId,
        'onShiftAndManagers',
        {
          title: `push.staff_transfer_${kind}.title`,
          body: `push.staff_transfer_${kind}.body`,
          args: {
            itemCount: String(itemCount),
            organizationName: name,
            storeName: other.name,
          },
          localizedArgs: (lang) => ({
            ingredient: ingredientName
              ? (localize(ingredientName, lang) ?? '')
              : '',
          }),
          path: `/inventory/transfers/${transferId}?${organizationQuery(slug)}`,
          tag: `inventory-transfer-${kind}:${transferId}`,
          ttlSeconds: DAY_MS / 1000,
        },
        { inventoryTransaction: ['create'] },
      );
    } catch (error) {
      this.logger.error(error);
    }
  }

  // 同一張訂單可能同時是全品牌與門市的里程碑，合成一則
  @OnEvent(CUSTOMER_MILESTONE_EVENT, { async: true })
  async onCustomerMilestone(event: CustomerMilestoneEvent) {
    try {
      const notices = event.notices.filter(
        (notice) => notice.kind !== 'revoked',
      );
      const openStores = notices.some(
        ({ kind, organizationId }) =>
          kind === 'approaching' && organizationId === null,
      )
        ? (
            await this.db
              .select({ id: organization.id })
              .from(organization)
              .where(isNull(organization.closedAt))
          ).map(({ id }) => id)
        : [];
      const pushes = new Map<
        string,
        {
          brand: boolean;
          notice: Exclude<CustomerMilestoneNotice, { kind: 'revoked' }>;
          store: boolean;
          storeId: string;
        }
      >();
      for (const notice of notices) {
        const storeIds =
          notice.kind === 'reached'
            ? [notice.sellerId]
            : notice.organizationId === null
              ? openStores
              : [notice.organizationId];
        for (const storeId of storeIds) {
          const key = [
            storeId,
            notice.kind === 'reached' ? notice.orderId : '',
            notice.serial,
          ].join(':');
          const merged = pushes.get(key);
          pushes.set(key, {
            brand: !!merged?.brand || notice.organizationId === null,
            notice,
            store: !!merged?.store || notice.organizationId !== null,
            storeId,
          });
        }
      }

      const organizations = await this.organizationsById(
        [...pushes.values()].map(({ storeId }) => storeId),
      );
      const orderNumbers = await this.orderNumbersById(
        notices.flatMap((notice) =>
          notice.kind === 'reached' ? notice.orderId : [],
        ),
      );
      for (const { brand, notice, store, storeId } of pushes.values()) {
        const { name, slug } = organizations.get(storeId)!;
        const reached = notice.kind === 'reached';
        await this.push(storeId, 'onShiftAndManagers', {
          title: `push.staff_customer_milestone_${notice.kind}.title`,
          body: `push.staff_customer_milestone_${notice.kind}.body`,
          args: {
            organizationName: name,
            serial: notice.serial.toLocaleString('en'),
            ...(reached
              ? { orderNumber: orderNumbers.get(notice.orderId) ?? '' }
              : { remaining: String(notice.remaining) }),
          },
          localizedArgs: (lang) => ({
            scopes: new Intl.ListFormat(lang, { type: 'conjunction' }).format([
              ...(brand ? [localize(BRAND_SCOPE_NAME, lang) ?? ''] : []),
              ...(store ? [name] : []),
            ]),
          }),
          path: `/orders/board?${organizationQuery(slug)}`,
          tag: `customer-milestone-${notice.kind}:${reached ? notice.orderId : storeId}:${notice.serial}`,
          ttlSeconds: STAFF_PUSH_TTL_SECONDS,
        }).catch((error: unknown) => this.logger.error(error));
      }
    } catch (error) {
      this.logger.error(error);
    }
  }

  async recipients(
    organizationId: string,
    audience: Audience,
    permission: PermissionRequest = { order: ['read'] },
    now = new Date(),
  ): Promise<string[]> {
    const members = await this.db
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), notBanned(now)));
    const managers = members
      .filter(({ role }) => MANAGER_ROLES.includes(role))
      .map(({ userId }) => userId);
    const readers = members
      .filter(({ role }) => isAuthorized(role, permission))
      .map(({ userId }) => userId);
    if (audience === 'managers' || !readers.length) return managers;

    const lastPunches = await this.db
      .selectDistinctOn([attendanceEmployee.userId], {
        userId: attendanceEmployee.userId,
        action: attendanceEvent.action,
        startsAt: attendanceShift.startsAt,
        endsAt: attendanceShift.endsAt,
        status: attendanceShift.status,
      })
      .from(attendanceEvent)
      .innerJoin(
        attendanceEmployee,
        eq(attendanceEmployee.id, attendanceEvent.employeeId),
      )
      .innerJoin(
        attendanceShift,
        eq(attendanceShift.id, attendanceEvent.shiftId),
      )
      .where(
        and(
          eq(attendanceEvent.organizationId, organizationId),
          inArray(attendanceEmployee.userId, readers),
        ),
      )
      .orderBy(attendanceEmployee.userId, desc(attendanceEvent.occurredAt));
    const onShift = lastPunches
      .filter(
        ({ action, startsAt, endsAt, status }) =>
          ON_SHIFT_ACTIONS.includes(action) &&
          status !== 'cancelled' &&
          startsAt.getTime() - ON_SHIFT_GRACE_MS <= now.getTime() &&
          now.getTime() <= endsAt.getTime() + ON_SHIFT_GRACE_MS,
      )
      .map(({ userId }) => userId);

    if (audience === 'onShiftAndManagers')
      return [...new Set([...managers, ...onShift])];

    return onShift.length ? onShift : managers;
  }

  private async push(
    organizationId: string,
    audience: Audience,
    message: PushMessage,
    permission: PermissionRequest = { order: ['read'] },
  ): Promise<void> {
    const userIds = await this.recipients(organizationId, audience, permission);
    const pushed = await this.notifications.pushToAdminUsers(userIds, message);
    if (pushed || audience !== 'onShift') return;

    const managers = await this.recipients(
      organizationId,
      'managers',
      permission,
    );
    const others = managers.filter((userId) => !userIds.includes(userId));
    if (others.length)
      await this.notifications.pushToAdminUsers(others, message);
  }

  private async orderNumbersById(ids: string[]) {
    const rows = ids.length
      ? await this.db
          .select({ id: order.id, orderNumber: order.orderNumber })
          .from(order)
          .where(inArray(order.id, ids))
      : [];

    return new Map(rows.map(({ id, orderNumber }) => [id, orderNumber]));
  }

  private async organizationsById(ids: string[]) {
    if (!ids.length) return new Map<string, { name: string; slug: string }>();

    const rows = await this.db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
      })
      .from(organization)
      .where(inArray(organization.id, [...new Set(ids)]));

    return new Map(rows.map(({ id, ...rest }) => [id, rest]));
  }

  private async openOrganizations(ids: string[], now: Date) {
    const unique = [...new Set(ids)];
    const [rows, specialHours] = await Promise.all([
      this.db
        .select({
          id: organization.id,
          name: organization.name,
          openingHours: organization.openingHours,
          slug: organization.slug,
        })
        .from(organization)
        .where(
          and(inArray(organization.id, unique), isNull(organization.closedAt)),
        ),
      findSpecialHoursByOrganization(
        this.db,
        unique,
        new Date(now.getTime() - DAY_MS),
        new Date(now.getTime() + DAY_MS),
      ),
    ]);

    return new Map(
      rows
        .filter(({ id, openingHours }) => {
          const calendar = openingCalendar(
            openingHours,
            specialHours.get(id) ?? [],
          );

          return (
            calendar.isOpenAt(now) &&
            calendar.isOpenAt(
              new Date(now.getTime() - PRINTER_OPENING_GRACE_MS),
            )
          );
        })
        .map(({ id, name, slug }) => [id, { name, slug }]),
    );
  }
}
