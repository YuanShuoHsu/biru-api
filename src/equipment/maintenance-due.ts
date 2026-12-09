import { eq, sql } from 'drizzle-orm';

import {
  equipmentMaintenanceLog,
  equipmentMaintenanceTask,
} from '../db/schema/equipment.js';

export const MAINTENANCE_REMINDER_DAYS = 7;

export const lastPerformedAtSql = () =>
  sql<Date | null>`(select max(${equipmentMaintenanceLog.performedAt}) from ${equipmentMaintenanceLog} where ${eq(equipmentMaintenanceLog.taskId, equipmentMaintenanceTask.id)})`.mapWith(
    equipmentMaintenanceLog.performedAt,
  );

export const dueAtSql = () =>
  sql<Date>`coalesce(${lastPerformedAtSql()}, ${equipmentMaintenanceTask.createdAt}) + make_interval(days => ${equipmentMaintenanceTask.intervalDays})`.mapWith(
    equipmentMaintenanceTask.createdAt,
  );
