import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  lt,
  sql,
  type SQL,
} from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';

import {
  equipment,
  equipmentMaintenanceLog,
  equipmentMaintenanceTask,
} from '../db/schema/equipment.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  CreateEquipmentMaintenanceLogDto,
  EquipmentMaintenanceLogListResponseDto,
  EquipmentMaintenanceLogResponseDto,
} from './dto/equipment-maintenance-log.dto.js';
import type {
  CreateEquipmentDto,
  CreateEquipmentMaintenanceTaskDto,
  EquipmentListResponseDto,
  EquipmentMaintenanceDueQueryDto,
  EquipmentMaintenanceDueResponseDto,
  EquipmentMaintenanceTaskResponseDto,
  EquipmentQueryDto,
  EquipmentResponseDto,
  UpdateEquipmentDto,
  UpdateEquipmentMaintenanceTaskDto,
} from './dto/equipment.dto.js';
import {
  badRequestError,
  notFoundError,
  notFoundOnForeignKeyViolation,
} from './equipment-errors.js';
import {
  dueAtSql,
  lastPerformedAtSql,
  MAINTENANCE_REMINDER_DAYS,
} from './maintenance-due.js';

@Injectable()
export class EquipmentService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    { limit = 10, offset = 0 }: EquipmentQueryDto = {},
  ): Promise<EquipmentListResponseDto> {
    const where = eq(equipment.organizationId, organizationId);

    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(equipment)
        .where(where)
        .orderBy(asc(equipment.name), asc(equipment.id))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(equipment).where(where),
    ]);

    const tasks = rows.length
      ? await this.selectTasks(
          inArray(
            equipmentMaintenanceTask.equipmentId,
            rows.map(({ id }) => id),
          ),
        )
      : [];

    return {
      data: rows.map((row) => ({
        ...row,
        tasks: tasks.filter(({ equipmentId }) => equipmentId === row.id),
      })),
      total,
    };
  }

  async findOne(
    organizationId: string,
    id: string,
  ): Promise<EquipmentResponseDto> {
    const row = await this.findEquipment(organizationId, id);
    const tasks = await this.selectTasks(
      eq(equipmentMaintenanceTask.equipmentId, id),
    );

    return { ...row, tasks };
  }

  async findDue(
    organizationId: string,
    {
      withinDays = MAINTENANCE_REMINDER_DAYS,
    }: EquipmentMaintenanceDueQueryDto = {},
    now = new Date(),
  ): Promise<EquipmentMaintenanceDueResponseDto[]> {
    const rows = await this.db
      .select({
        id: equipmentMaintenanceTask.id,
        equipmentId: equipmentMaintenanceTask.equipmentId,
        equipmentName: equipment.name,
        name: equipmentMaintenanceTask.name,
        intervalDays: equipmentMaintenanceTask.intervalDays,
        lastPerformedAt: lastPerformedAtSql(),
        dueAt: dueAtSql(),
      })
      .from(equipmentMaintenanceTask)
      .innerJoin(
        equipment,
        eq(equipment.id, equipmentMaintenanceTask.equipmentId),
      )
      .where(
        and(
          eq(equipment.organizationId, organizationId),
          lt(
            dueAtSql(),
            utcTimestampParam(
              new Date(
                platformMidnight(now.getTime()) + (withinDays + 1) * DAY_MS,
              ),
            ),
          ),
        ),
      )
      .orderBy(asc(dueAtSql()), asc(equipmentMaintenanceTask.id));

    return rows.map((row) => ({ ...row, overdue: row.dueAt <= now }));
  }

  async create(
    organizationId: string,
    { name, brand, model, purchasedOn, note }: CreateEquipmentDto,
  ): Promise<EquipmentResponseDto> {
    const [row] = await this.db
      .insert(equipment)
      .values({
        id: randomUUID(),
        organizationId,
        name,
        brand,
        model,
        purchasedOn,
        note,
      })
      .returning();

    return { ...row, tasks: [] };
  }

  async update(
    organizationId: string,
    id: string,
    { name, brand, model, purchasedOn, note }: UpdateEquipmentDto,
  ): Promise<EquipmentResponseDto> {
    if (
      [name, brand, model, purchasedOn, note].some(
        (value) => value !== undefined,
      )
    ) {
      const [row] = await this.db
        .update(equipment)
        .set({ name, brand, model, purchasedOn, note, updatedAt: new Date() })
        .where(this.ownEquipment(organizationId, id))
        .returning({ id: equipment.id });
      if (!row) throw notFoundError('equipmentNotFound');
    }

    return this.findOne(organizationId, id);
  }

  async remove(organizationId: string, id: string): Promise<void> {
    const deleted = await this.db
      .delete(equipment)
      .where(this.ownEquipment(organizationId, id))
      .returning({ id: equipment.id });
    if (!deleted.length) throw notFoundError('equipmentNotFound');
  }

  async createTask(
    organizationId: string,
    equipmentId: string,
    { name, intervalDays }: CreateEquipmentMaintenanceTaskDto,
  ): Promise<EquipmentMaintenanceTaskResponseDto> {
    await this.findEquipment(organizationId, equipmentId);

    const [{ id }] = await this.db
      .insert(equipmentMaintenanceTask)
      .values({
        id: randomUUID(),
        equipmentId,
        name,
        intervalDays,
        sortOrder: sql`(select coalesce(max(${equipmentMaintenanceTask.sortOrder}) + 1, 0) from ${equipmentMaintenanceTask} where ${equipmentMaintenanceTask.equipmentId} = ${equipmentId})`,
      })
      .returning({ id: equipmentMaintenanceTask.id })
      .catch(
        notFoundOnForeignKeyViolation(
          'equipmentNotFound',
          'equipment_maintenance_task_equipment_id_equipment_id_fk',
        ),
      );

    return this.findTask(equipmentId, id);
  }

  async updateTask(
    organizationId: string,
    equipmentId: string,
    taskId: string,
    { name, intervalDays }: UpdateEquipmentMaintenanceTaskDto,
  ): Promise<EquipmentMaintenanceTaskResponseDto> {
    await this.findEquipment(organizationId, equipmentId);

    if ([name, intervalDays].some((value) => value !== undefined))
      await this.db
        .update(equipmentMaintenanceTask)
        .set({ name, intervalDays, updatedAt: new Date() })
        .where(this.ownTask(equipmentId, taskId));

    return this.findTask(equipmentId, taskId);
  }

  async removeTask(
    organizationId: string,
    equipmentId: string,
    taskId: string,
  ): Promise<void> {
    await this.findEquipment(organizationId, equipmentId);

    const deleted = await this.db
      .delete(equipmentMaintenanceTask)
      .where(this.ownTask(equipmentId, taskId))
      .returning({ id: equipmentMaintenanceTask.id });
    if (!deleted.length)
      throw notFoundError('equipmentMaintenanceTaskNotFound');
  }

  async findLogs(
    organizationId: string,
    equipmentId: string,
    taskId: string,
    { limit = 10, offset = 0 }: EquipmentQueryDto = {},
  ): Promise<EquipmentMaintenanceLogListResponseDto> {
    await this.findEquipment(organizationId, equipmentId);
    await this.findTask(equipmentId, taskId);

    const where = eq(equipmentMaintenanceLog.taskId, taskId);

    const [data, [{ total }]] = await Promise.all([
      this.selectLogs()
        .where(where)
        .orderBy(
          desc(equipmentMaintenanceLog.performedAt),
          desc(equipmentMaintenanceLog.id),
        )
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(equipmentMaintenanceLog)
        .where(where),
    ]);

    return { data, total };
  }

  async createLog(
    organizationId: string,
    equipmentId: string,
    taskId: string,
    userId: string,
    { performedAt, note }: CreateEquipmentMaintenanceLogDto,
  ): Promise<EquipmentMaintenanceLogResponseDto> {
    await this.findEquipment(organizationId, equipmentId);
    await this.findTask(equipmentId, taskId);

    const now = new Date();
    const performed = performedAt ? new Date(performedAt) : now;
    if (performed > now) throw badRequestError('equipmentMaintenanceInFuture');

    const id = randomUUID();
    await this.db
      .insert(equipmentMaintenanceLog)
      .values({
        id,
        taskId,
        performedAt: performed,
        performedBy: userId,
        note,
      })
      .catch(
        notFoundOnForeignKeyViolation(
          'equipmentMaintenanceTaskNotFound',
          // Postgres 把超過 63 bytes 的約束名稱截斷
          'equipment_maintenance_log_task_id_equipment_maintenance_task_id',
        ),
      );

    const [row] = await this.selectLogs().where(
      eq(equipmentMaintenanceLog.id, id),
    );

    return row;
  }

  private async findEquipment(organizationId: string, id: string) {
    const [row] = await this.db
      .select()
      .from(equipment)
      .where(this.ownEquipment(organizationId, id));
    if (!row) throw notFoundError('equipmentNotFound');

    return row;
  }

  private async findTask(equipmentId: string, taskId: string) {
    const [row] = await this.selectTasks(this.ownTask(equipmentId, taskId));
    if (!row) throw notFoundError('equipmentMaintenanceTaskNotFound');

    return row;
  }

  private selectTasks(where: SQL | undefined) {
    return this.db
      .select({
        ...getTableColumns(equipmentMaintenanceTask),
        lastPerformedAt: lastPerformedAtSql(),
        dueAt: dueAtSql(),
      })
      .from(equipmentMaintenanceTask)
      .where(where)
      .orderBy(
        asc(equipmentMaintenanceTask.sortOrder),
        asc(equipmentMaintenanceTask.id),
      );
  }

  private selectLogs() {
    return this.db
      .select({
        ...getTableColumns(equipmentMaintenanceLog),
        performedByName: user.name,
        performedByEmail: user.email,
      })
      .from(equipmentMaintenanceLog)
      .leftJoin(user, eq(user.id, equipmentMaintenanceLog.performedBy));
  }

  private ownEquipment(organizationId: string, id: string) {
    return and(
      eq(equipment.organizationId, organizationId),
      eq(equipment.id, id),
    );
  }

  private ownTask(equipmentId: string, taskId: string) {
    return and(
      eq(equipmentMaintenanceTask.equipmentId, equipmentId),
      eq(equipmentMaintenanceTask.id, taskId),
    );
  }
}
