import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import * as permissions from '../auth/permissions.js';
import * as schema from '../db/schema/index.js';
import { order } from '../db/schema/orders.js';
import { printer } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { EventsGateway } from '../events/events.gateway.js';
import { PrintersService } from '../printers/printers.service.js';
import type { AdminReservationsService } from '../reservations/admin-reservations.service.js';

import type { NotificationsService } from './notifications.service.js';
import { StaffNotificationsService } from './staff-notifications.service.js';

vi.mock('../auth/permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof permissions>();
  return { ...actual, isAuthorized: vi.fn(actual.isAuthorized) };
});

const { isAuthorized: actualIsAuthorized } = await vi.importActual<
  typeof permissions
>('../auth/permissions.js');

const ORG = 'org';
const OPEN_AT = new Date('2026-12-16T04:00:00Z');
const CLOSED_AT = new Date('2026-12-16T19:00:00Z');
const MINUTE = 60_000;

describe('StaffNotificationsService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: StaffNotificationsService;
  const isOrdersBoardWatched = vi.fn<EventsGateway['isOrdersBoardWatched']>();
  const pushToAdminUsers = vi.fn<NotificationsService['pushToAdminUsers']>();

  const pushedTo = () =>
    pushToAdminUsers.mock.calls.map(([userIds, { tag }]) => ({
      tag,
      userIds: userIds.toSorted(),
    }));

  const punch = async (
    employeeId: string,
    actions: string[],
    shift: { endedMinutesAgo?: number; status?: string } = {},
  ) => {
    const endedMinutesAgo = shift.endedMinutesAgo ?? -240;
    await client.query(
      `insert into attendance_shift (id, organization_id, employee_id, starts_at, ends_at, status)
       values ($1, $2, $1, now() - make_interval(mins => $3 + 480), now() - make_interval(mins => $3), $4)`,
      [employeeId, ORG, endedMinutesAgo, shift.status ?? 'scheduled'],
    );
    for (const [index, action] of actions.entries())
      await client.query(
        `insert into attendance_event (id, organization_id, employee_id, shift_id, action, occurred_at, latitude, longitude, accuracy, source_ip, idempotency_key)
         values ($1, $2, $3, $3, $4, now() - make_interval(mins => $5), 0, 0, 0, '203.0.113.1', $1)`,
        [
          `${employeeId}-${index}`,
          ORG,
          employeeId,
          action,
          (actions.length - index) * 10,
        ],
      );
  };

  const claimTablesInUse = vi.fn();

  const insertOrder = (id: string, firedMinutesAgo: number, at = OPEN_AT) =>
    db.insert(order).values({
      customer: { name: '客人' },
      firedAt: new Date(at.getTime() - firedMinutesAgo * MINUTE),
      id,
      mode: 'counter',
      orderNumber: id,
      orderStatus: 'OrderProcessing',
      paymentDate: new Date(at.getTime() - firedMinutesAgo * MINUTE),
      paymentMethod: 'Cash',
      sellerId: ORG,
      subtotal: '100',
    });

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values ('${ORG}', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 07:00-22:00');
       insert into "user" (id, name, first_name, email, lang, banned) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW', false),
         ('admin', 'Admin', 'Admin', 'admin@example.com', 'zh-TW', false),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW', false),
         ('ben', 'Ben', 'Ben', 'ben@example.com', 'zh-TW', false),
         ('cat', 'Cat', 'Cat', 'cat@example.com', 'zh-TW', false),
         ('banned', 'Banned', 'Banned', 'banned@example.com', 'zh-TW', true);
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m-owner', '${ORG}', 'owner', 'owner', now()),
         ('m-admin', '${ORG}', 'admin', 'admin', now()),
         ('m-amy', '${ORG}', 'amy', 'member', now()),
         ('m-ben', '${ORG}', 'ben', 'member', now()),
         ('m-cat', '${ORG}', 'cat', 'member', now()),
         ('m-banned', '${ORG}', 'banned', 'admin', now());
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('amy', '${ORG}', 'amy', now() - interval '1 year'),
         ('ben', '${ORG}', 'ben', now() - interval '1 year'),
         ('cat', '${ORG}', 'cat', now() - interval '1 year');`,
    );

    service = new StaffNotificationsService(
      db as unknown as DrizzleDB,
      { isOrdersBoardWatched } as unknown as EventsGateway,
      { pushToAdminUsers } as unknown as NotificationsService,
      new PrintersService(
        db as unknown as DrizzleDB,
        {
          getOrThrow: () => 'https://api.example.com',
        } as unknown as ConfigService,
      ),
      { claimTablesInUse } as unknown as AdminReservationsService,
    );
  }, 120_000);

  beforeEach(() => {
    isOrdersBoardWatched.mockReturnValue(false);
    pushToAdminUsers.mockResolvedValue(true);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    vi.mocked(permissions.isAuthorized).mockImplementation(actualIsAuthorized);
    await client.exec(
      `delete from attendance_event; delete from attendance_shift; delete from "order"; delete from printer; delete from inventory_transfer; delete from organization where id = 'other';`,
    );
  });

  afterAll(async () => {
    await client.close();
  });

  describe('收件人', () => {
    it('只推給最後一筆打卡是上班或休息結束的員工', async () => {
      await punch('amy', ['clockIn']);
      await punch('ben', ['clockIn', 'breakStart', 'breakEnd']);
      await punch('cat', ['clockIn', 'breakStart']);
      await insertOrder('o1', 2);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'order-unattended:o1', userIds: ['amy', 'ben'] },
      ]);
    });

    it('已下班的員工不算在班，沒人在班時改推給未被停權的 owner、admin', async () => {
      await punch('amy', ['clockIn', 'clockOut']);
      await punch('cat', ['clockIn', 'breakStart']);
      await insertOrder('o1', 2);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'order-unattended:o1', userIds: ['admin', 'owner'] },
      ]);
    });

    it('沒有 order:read 的角色即使在班也不推', async () => {
      vi.mocked(permissions.isAuthorized).mockImplementation(
        (role) => role !== 'member',
      );
      await punch('amy', ['clockIn']);
      await insertOrder('o1', 2);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'order-unattended:o1', userIds: ['admin', 'owner'] },
      ]);
    });

    it('班表結束超過寬限或已取消時，即使沒打下班卡也不算在班', async () => {
      await punch('amy', ['clockIn'], { endedMinutesAgo: 31 });
      await punch('ben', ['clockIn'], { status: 'cancelled' });
      await punch('cat', ['clockIn'], { endedMinutesAgo: 29 });
      await insertOrder('o1', 2);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'order-unattended:o1', userIds: ['cat'] },
      ]);
    });
  });

  it('訂位桌還有其他客人時推給在班的店員，寫明時間與桌號', async () => {
    await punch('amy', ['clockIn']);
    claimTablesInUse.mockResolvedValue([
      {
        id: 'r1',
        organizationId: ORG,
        startAt: new Date('2027-01-15T12:00:00+08:00'),
        tableNumbers: [1, 2],
      },
    ]);

    await expect(service.notifyReservedTablesInUse()).resolves.toBe(1);
    expect(pushToAdminUsers).toHaveBeenCalledExactlyOnceWith(
      expect.any(Array),
      expect.objectContaining({
        args: { organizationName: '碧露', tableNumbers: '1＋2', time: '12:00' },
        path: '/reservations?organization=biru',
        tag: 'reservation-table-in-use:r1',
      }),
    );
  });

  it('桌邊呼叫推播給在班的店員，點開到該門市的看板', async () => {
    await punch('amy', ['clockIn']);

    await service.onServiceCallCreated({
      organizationId: ORG,
      serviceCallId: 'c1',
      tableNumber: 3,
      type: 'cleaning',
    });

    expect(pushToAdminUsers).toHaveBeenCalledExactlyOnceWith(
      ['amy'],
      expect.objectContaining({
        args: { organizationName: '碧露', tableNumber: '3' },
        path: '/orders/board?organization=biru',
        tag: 'service-call:c1',
        title: 'push.staff_service_call_cleaning.title',
      }),
    );
  });

  it('桌邊呼叫超過 3 分鐘沒人接手時再推播一次，已接手的不推播', async () => {
    await client.exec(diningTablesSql(ORG, 2));
    const insertCall = (id: string, table: number, status: string) =>
      client.query(
        `insert into service_call (id, organization_id, dining_table_id, type, status, created_at) values ($1, $2, $3, 'assistance', $4, $5)`,
        [id, ORG, `${ORG}-table-${table}`, status, '2026-12-16 04:00:00'],
      );
    await insertCall('waiting', 1, 'pending');
    await insertCall('handled', 2, 'accepted');
    const at = (minutes: number) =>
      new Date(OPEN_AT.getTime() + minutes * MINUTE);

    await expect(service.notifyUnansweredServiceCalls(at(2))).resolves.toBe(0);
    await expect(service.notifyUnansweredServiceCalls(at(3))).resolves.toBe(1);
    await expect(service.notifyUnansweredServiceCalls(at(9))).resolves.toBe(0);

    expect(pushToAdminUsers).toHaveBeenCalledExactlyOnceWith(
      expect.any(Array),
      expect.objectContaining({
        args: { organizationName: '碧露', tableNumber: '1' },
        tag: 'service-call-reminder:waiting',
        title: 'push.staff_service_call_assistance_reminder.title',
      }),
    );
    await client.exec('delete from dining_table');
  });

  it('印過的預約小單失效時，請在班的店員收掉原桌的牌子', async () => {
    await punch('amy', ['clockIn']);

    await service.onReservationSlipVoided({
      organizationId: ORG,
      reservationId: 'r1',
      startAt: new Date('2027-01-15T12:00:00+08:00'),
      tableNumbers: [3],
    });

    expect(pushToAdminUsers).toHaveBeenCalledExactlyOnceWith(
      expect.any(Array),
      expect.objectContaining({
        args: { organizationName: '碧露', tableNumbers: '3', time: '12:00' },
        path: '/reservations?organization=biru',
        tag: 'reservation-slip-voided:r1',
      }),
    );
  });

  describe('notifyUnattendedOrders', () => {
    it('開始製作超過 60 秒、15 分鐘內且仍在製作中的訂單只推一次', async () => {
      await insertOrder('fresh', 0.5);
      await insertOrder('due', 2);
      await insertOrder('stale', 20);

      await expect(service.notifyUnattendedOrders(OPEN_AT)).resolves.toBe(1);
      await expect(
        service.notifyUnattendedOrders(new Date(OPEN_AT.getTime() + MINUTE)),
      ).resolves.toBe(1);
      await expect(
        service.notifyUnattendedOrders(new Date(OPEN_AT.getTime() + MINUTE)),
      ).resolves.toBe(0);

      expect(pushedTo().map(({ tag }) => tag)).toEqual([
        'order-unattended:due',
        'order-unattended:fresh',
      ]);
    });

    it('有人開著訂單看板時不推，也不記為已通知', async () => {
      isOrdersBoardWatched.mockReturnValue(true);
      await insertOrder('o1', 2);

      await expect(service.notifyUnattendedOrders(OPEN_AT)).resolves.toBe(0);
      expect(isOrdersBoardWatched).toHaveBeenCalledWith(ORG);
      expect(pushToAdminUsers).not.toHaveBeenCalled();

      isOrdersBoardWatched.mockReturnValue(false);
      await expect(service.notifyUnattendedOrders(OPEN_AT)).resolves.toBe(1);
    });

    it('預約單付款後先不推，開始製作超過 60 秒才推', async () => {
      await insertOrder('scheduled', 0);
      await db
        .update(order)
        .set({
          firedAt: null,
          mode: 'pickup',
          paymentDate: new Date(OPEN_AT.getTime() - 300 * MINUTE),
          pickupTime: new Date(OPEN_AT.getTime() + 15 * MINUTE),
        })
        .where(eq(order.id, 'scheduled'));

      await expect(service.notifyUnattendedOrders(OPEN_AT)).resolves.toBe(0);

      await db
        .update(order)
        .set({ firedAt: OPEN_AT })
        .where(eq(order.id, 'scheduled'));

      await expect(
        service.notifyUnattendedOrders(
          new Date(OPEN_AT.getTime() + 0.5 * MINUTE),
        ),
      ).resolves.toBe(0);
      await expect(
        service.notifyUnattendedOrders(new Date(OPEN_AT.getTime() + MINUTE)),
      ).resolves.toBe(1);
      expect(pushedTo().map(({ tag }) => tag)).toEqual([
        'order-unattended:scheduled',
      ]);
    });

    it('在班員工都沒收到推播時改推 owner、admin', async () => {
      await insertOrder('o1', 2);
      await punch('amy', ['clockIn']);
      pushToAdminUsers.mockResolvedValueOnce(false);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'order-unattended:o1', userIds: ['amy'] },
        { tag: 'order-unattended:o1', userIds: ['admin', 'owner'] },
      ]);
    });

    it('沒人在班而 owner、admin 也沒收到時，不對同一批人再推一次', async () => {
      await insertOrder('o1', 2);
      pushToAdminUsers.mockResolvedValueOnce(false);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'order-unattended:o1', userIds: ['admin', 'owner'] },
      ]);
    });

    it('一筆推播失敗不影響其他訂單', async () => {
      pushToAdminUsers.mockRejectedValueOnce(new Error('push down'));
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      await insertOrder('o1', 3);
      await insertOrder('o2', 2);

      await expect(service.notifyUnattendedOrders(OPEN_AT)).resolves.toBe(2);
      expect(pushToAdminUsers).toHaveBeenCalledTimes(2);
      expect(logged).toHaveBeenCalledTimes(1);
      logged.mockRestore();
    });

    it('不在製作中的訂單不推', async () => {
      await insertOrder('o1', 2);
      await db
        .update(order)
        .set({ orderStatus: 'OrderPickupAvailable' })
        .where(eq(order.id, 'o1'));

      await expect(service.notifyUnattendedOrders(OPEN_AT)).resolves.toBe(0);
    });

    it('推播的連結指向該門市的訂單看板', async () => {
      await insertOrder('o1', 2);

      await service.notifyUnattendedOrders(OPEN_AT);

      expect(pushToAdminUsers.mock.calls[0][1]).toMatchObject({
        args: { orderNumber: 'o1', organizationName: '碧露' },
        path: '/orders/board?organization=biru',
      });
    });
  });

  describe('notifyOfflinePrinters', () => {
    const OFFLINE_SINCE = new Date('2026-12-01T00:00:00Z');
    const insertPrinter = (lastSeenAt: Date | null) =>
      db.insert(printer).values({
        digestHa1: 'ha1',
        id: 'p1',
        lastSeenAt,
        organizationId: ORG,
        purpose: 'invoice',
        username: 'biru-p1',
      });

    it('標籤機離線時推標籤機的訊息', async () => {
      await insertPrinter(OFFLINE_SINCE);
      await db.update(printer).set({ purpose: 'label' });

      await expect(service.notifyOfflinePrinters(OPEN_AT)).resolves.toBe(1);
      expect(pushToAdminUsers.mock.calls[0][1].title).toBe(
        'push.staff_label_printer_offline.title',
      );
    });

    it('營業時間內離線的發票機只推一次，恢復上線後重置', async () => {
      await insertPrinter(OFFLINE_SINCE);

      await expect(service.notifyOfflinePrinters(OPEN_AT)).resolves.toBe(1);
      await expect(service.notifyOfflinePrinters(OPEN_AT)).resolves.toBe(0);
      expect(pushedTo()).toEqual([
        { tag: 'printer-offline:p1', userIds: ['admin', 'owner'] },
      ]);
      expect(pushToAdminUsers.mock.calls[0][1].path).toBe(
        '/orders/board?organization=biru',
      );

      await db
        .update(printer)
        .set({
          lastSeenAt: new Date(),
          offlineNotifiedAt: new Date(Date.now() - 5 * MINUTE),
        })
        .where(eq(printer.id, 'p1'));
      await expect(service.notifyOfflinePrinters(OPEN_AT)).resolves.toBe(0);
      const [{ offlineNotifiedAt }] = await db.select().from(printer);
      expect(offlineNotifiedAt).toBeNull();

      await db
        .update(printer)
        .set({ lastSeenAt: new Date(Date.now() - 10 * MINUTE) })
        .where(eq(printer.id, 'p1'));
      await expect(service.notifyOfflinePrinters(OPEN_AT)).resolves.toBe(1);
    });

    it('剛設定或重設、還沒連過線的發票機不推', async () => {
      await insertPrinter(null);

      await expect(service.notifyOfflinePrinters(OPEN_AT)).resolves.toBe(0);
      expect(pushToAdminUsers).not.toHaveBeenCalled();
    });

    it('營業時間外不推，也不記為已通知', async () => {
      await insertPrinter(OFFLINE_SINCE);

      await expect(service.notifyOfflinePrinters(CLOSED_AT)).resolves.toBe(0);
      expect(pushToAdminUsers).not.toHaveBeenCalled();
      const [{ offlineNotifiedAt }] = await db.select().from(printer);
      expect(offlineNotifiedAt).toBeNull();
    });

    it('開店 15 分鐘內不推，也不記為已通知，之後才推', async () => {
      await insertPrinter(OFFLINE_SINCE);

      await expect(
        service.notifyOfflinePrinters(new Date('2026-12-15T23:14:00Z')),
      ).resolves.toBe(0);
      const [{ offlineNotifiedAt }] = await db.select().from(printer);
      expect(offlineNotifiedAt).toBeNull();

      await expect(
        service.notifyOfflinePrinters(new Date('2026-12-15T23:15:00Z')),
      ).resolves.toBe(1);
    });

    it('推給在班員工', async () => {
      await punch('amy', ['clockIn']);
      await insertPrinter(OFFLINE_SINCE);

      await service.notifyOfflinePrinters(OPEN_AT);

      expect(pushedTo()).toEqual([
        { tag: 'printer-offline:p1', userIds: ['amy'] },
      ]);
    });
  });

  describe('onStatusUpdated', () => {
    it('訂單轉為付款異常時推給 owner、admin，不看出勤', async () => {
      await punch('amy', ['clockIn']);
      await insertOrder('o1', 2);

      await service.onStatusUpdated({
        orderId: 'o1',
        orderStatus: 'OrderProblem',
        organizationId: ORG,
        direction: 'cancel',
      });

      expect(pushedTo()).toEqual([
        { tag: 'order-problem:o1', userIds: ['admin', 'owner'] },
      ]);
      expect(pushToAdminUsers.mock.calls[0][1].path).toBe(
        '/orders/list?organization=biru&quickFilterValue=o1',
      );
    });

    it('連結用訂單編號查，不用每天重編的取餐號碼', async () => {
      await insertOrder('o1', 2);
      await client.exec(
        `update "order" set confirmation_number = 'ORD123' where id = 'o1'`,
      );

      await service.onStatusUpdated({
        orderId: 'o1',
        orderStatus: 'OrderProblem',
        organizationId: ORG,
        direction: 'cancel',
      });

      expect(pushToAdminUsers.mock.calls[0][1]).toMatchObject({
        args: { orderNumber: 'o1' },
        path: '/orders/list?organization=biru&quickFilterValue=ORD123',
      });
    });

    it('其他狀態不推', async () => {
      await insertOrder('o1', 2);

      await service.onStatusUpdated({
        orderId: 'o1',
        orderStatus: 'OrderPickupAvailable',
        organizationId: ORG,
        direction: 'advance',
      });

      expect(pushToAdminUsers).not.toHaveBeenCalled();
    });
  });

  describe('onLowStockReached', () => {
    const milk = { id: 'milk', name: { en: 'Milk', 'zh-TW': '牛奶' } };
    const beans = { id: 'beans', name: { 'zh-TW': '咖啡豆' } };

    it('食材帳上變負數時推給在班員工，只列變負數的食材', async () => {
      await punch('amy', ['clockIn']);

      await service.onLowStockReached({
        organizationId: ORG,
        ingredients: [
          { ...milk, oversold: true },
          { id: 'sugar', name: { 'zh-TW': '砂糖' } },
          { ...beans, oversold: true },
        ],
      });

      expect(pushedTo()).toEqual([
        {
          tag: expect.stringMatching(/^ingredient-oversold:/),
          userIds: ['amy'],
        },
      ]);
      const [, message] = pushToAdminUsers.mock.calls[0];
      expect(message.path).toBe('/inventory/ingredients?organization=biru');
      expect(message.localizedArgs?.('zh-TW')).toEqual({
        ingredients: '牛奶和咖啡豆',
      });
      expect(message.localizedArgs?.('en')).toEqual({
        ingredients: 'Milk and 咖啡豆',
      });
    });

    it('沒有 inventory:read 的角色即使在班也不推，改推 owner、admin', async () => {
      await punch('amy', ['clockIn']);
      vi.mocked(permissions.isAuthorized).mockImplementation(
        (role, action) =>
          !(role === 'member' && 'inventory' in action) &&
          actualIsAuthorized(role, action),
      );

      await service.onLowStockReached({
        organizationId: ORG,
        ingredients: [{ ...milk, oversold: true }],
      });

      expect(pushedTo()).toEqual([
        {
          tag: expect.stringMatching(/^ingredient-oversold:/),
          userIds: ['admin', 'owner'],
        },
      ]);
    });

    it('同一食材再次變負數時不取代前一則推播', async () => {
      const event = {
        organizationId: ORG,
        ingredients: [{ ...milk, oversold: true }],
      };
      await service.onLowStockReached(event);
      await service.onLowStockReached(event);

      const [first, second] = pushedTo();
      expect(first.tag).not.toBe(second.tag);
    });

    it('只是低於低庫存門檻時不推', async () => {
      await service.onLowStockReached({
        organizationId: ORG,
        ingredients: [milk],
      });

      expect(pushToAdminUsers).not.toHaveBeenCalled();
    });
  });

  it('調撥通知推給當班與主管，內容寫對方門市', async () => {
    pushToAdminUsers.mockResolvedValue(true);
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('other', '二店', 'two', now(), 'TW', '桃園市', '大園區', '二路');
       insert into inventory_transfer (id, from_organization_id, to_organization_id, sent_at) values ('transfer', 'other', '${ORG}', now());
       insert into inventory_transfer_item (id, transfer_id, ingredient_name, quantity, unit_code) values
         ('item-1', 'transfer', '{"zh-TW":"牛奶"}', 1, 'MLT'),
         ('item-2', 'transfer', '{"zh-TW":"咖啡豆"}', 1, 'GRM');`,
    );

    await service.onInventoryTransfer({
      kind: 'sent',
      organizationId: ORG,
      transferId: 'transfer',
    });

    const [userIds, message] = pushToAdminUsers.mock.calls[0];
    expect(userIds).toEqual(expect.arrayContaining(['admin', 'owner']));
    expect(message).toMatchObject({
      args: { itemCount: '2', organizationName: '碧露', storeName: '二店' },
      path: '/inventory/transfers/transfer?organization=biru',
      title: 'push.staff_transfer_sent.title',
    });
  });

  it('同一張訂單的全品牌與門市里程碑合成一則，推給當班與主管', async () => {
    pushToAdminUsers.mockResolvedValue(true);
    await insertOrder('A7', 1);
    const reached = {
      kind: 'reached' as const,
      orderId: 'A7',
      sellerId: ORG,
      serial: 100,
    };

    await service.onCustomerMilestone({
      notices: [
        { ...reached, organizationId: null },
        { ...reached, organizationId: ORG },
      ],
    });

    expect(pushToAdminUsers).toHaveBeenCalledTimes(1);
    const [userIds, message] = pushToAdminUsers.mock.calls[0];
    expect(userIds).toEqual(expect.arrayContaining(['admin', 'owner']));
    expect(message).toMatchObject({
      args: { orderNumber: 'A7', organizationName: '碧露', serial: '100' },
      tag: 'customer-milestone-reached:A7:100',
      title: 'push.staff_customer_milestone_reached.title',
    });
    expect(message.localizedArgs?.('zh-TW')).toEqual({
      scopes: '全品牌和碧露',
    });
  });

  it('快到全品牌里程碑時提醒每間營業中的門市', async () => {
    pushToAdminUsers.mockResolvedValue(true);

    await service.onCustomerMilestone({
      notices: [
        {
          kind: 'approaching',
          organizationId: null,
          remaining: 10,
          serial: 100,
        },
      ],
    });

    expect(pushedTo().map(({ tag }) => tag)).toEqual([
      `customer-milestone-approaching:${ORG}:100`,
    ]);
    expect(pushToAdminUsers.mock.calls[0][1]).toMatchObject({
      args: { remaining: '10', serial: '100' },
    });
  });
});
