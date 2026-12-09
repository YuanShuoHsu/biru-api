import { and, eq, gte, inArray, sql } from 'drizzle-orm';

import {
  equipment,
  equipmentMaintenanceLog,
  equipmentMaintenanceTask,
  equipmentMaintenanceTaskMenuItem,
} from '../db/schema/equipment.js';
import { order, orderItem, type OrderStatus } from '../db/schema/orders.js';
import { refund } from '../db/schema/refunds.js';
import { isConfirmedRefund } from '../orders/counted-orders.js';

export const MAINTENANCE_REMINDER_DAYS = 7;

const SERVED_ORDER_STATUSES = [
  'OrderPickupAvailable',
  'OrderDelivered',
] as const satisfies readonly OrderStatus[];

export const lastPerformedAtSql = () =>
  sql<Date | null>`(select max(${equipmentMaintenanceLog.performedAt}) from ${equipmentMaintenanceLog} where ${eq(equipmentMaintenanceLog.taskId, equipmentMaintenanceTask.id)})`.mapWith(
    equipmentMaintenanceLog.performedAt,
  );

const cycleStartSql = () =>
  sql`coalesce(${lastPerformedAtSql()}, ${equipmentMaintenanceTask.createdAt})`;

export const dueAtSql = () =>
  sql<Date | null>`${cycleStartSql()} + make_interval(days => ${equipmentMaintenanceTask.intervalDays})`.mapWith(
    equipmentMaintenanceTask.createdAt,
  );

// 單表 select 會拿掉最外層欄位的表名，子查詢包成巢狀 SQL 才保留
const servedSinceCycleStartSql = () =>
  sql`(${sql`
  select coalesce(sum(greatest(${orderItem.orderQuantity} - refunded.quantity, 0)), 0)::int
  from ${order}
  join ${orderItem} on ${eq(orderItem.orderId, order.id)}
  cross join lateral (
    select coalesce(sum((refunded_item.value ->> 'quantity')::int), 0) as quantity
    from ${refund}
    cross join lateral jsonb_array_elements(coalesce(${refund.items}, '[]'::jsonb)) as refunded_item
    where ${and(
      eq(refund.orderId, order.id),
      isConfirmedRefund,
      sql`refunded_item.value ->> 'orderItemId' = ${orderItem.id}`,
    )}
  ) as refunded
  cross join lateral (
    select ${orderItem.menuItemId}
    union all
    select add_on.value ->> 'menuItemId'
    from jsonb_array_elements(coalesce(${orderItem.addOns}, '[]'::jsonb)) as add_on
  ) as served(menu_item_id)
  join ${equipmentMaintenanceTaskMenuItem} on ${and(
    eq(equipmentMaintenanceTaskMenuItem.taskId, equipmentMaintenanceTask.id),
    sql`${equipmentMaintenanceTaskMenuItem.menuItemId} = served.menu_item_id`,
  )}
  where ${and(
    eq(
      order.sellerId,
      sql`(select ${equipment.organizationId} from ${equipment} where ${eq(equipment.id, equipmentMaintenanceTask.equipmentId)})`,
    ),
    inArray(order.orderStatus, [...SERVED_ORDER_STATUSES]),
    gte(order.readyAt, cycleStartSql()),
  )}
`})`;

export const servingsSinceLastSql = () =>
  sql<
    number | null
  >`case when ${equipmentMaintenanceTask.intervalServings} is null then null else ${servedSinceCycleStartSql()} end`;

export const servingsReachedSql = () =>
  sql<boolean>`coalesce(${servingsSinceLastSql()} >= ${equipmentMaintenanceTask.intervalServings}, false)`;

export const menuItemIdsSql = () =>
  sql<
    string[]
  >`(${sql`select coalesce(json_agg(${equipmentMaintenanceTaskMenuItem.menuItemId} order by ${equipmentMaintenanceTaskMenuItem.menuItemId}), '[]'::json) from ${equipmentMaintenanceTaskMenuItem} where ${eq(equipmentMaintenanceTaskMenuItem.taskId, equipmentMaintenanceTask.id)}`})`;

type MaintenanceProgress = {
  dueAt: Date | null;
  intervalServings: number | null;
  servingsSinceLast: number | null;
};

export const servingsReached = ({
  intervalServings,
  servingsSinceLast,
}: MaintenanceProgress) =>
  intervalServings !== null &&
  servingsSinceLast !== null &&
  servingsSinceLast >= intervalServings;

export const isOverdue = (task: MaintenanceProgress, now: Date) =>
  servingsReached(task) || (task.dueAt !== null && task.dueAt <= now);
