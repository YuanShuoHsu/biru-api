import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  getTableColumns,
  ilike,
  inArray,
  lt,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { DAY_MS, platformMidnight } from '../common/constants/timezone.js';
import {
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  isForeignKeyViolation,
  pgConstraint,
} from '../common/utils/pg-errors.js';
import { utcTimestampParam } from '../common/utils/stats-buckets.js';

import {
  equipment,
  equipmentMaintenanceLog,
  equipmentMaintenanceTask,
  equipmentMaintenanceTaskMenuItem,
} from '../db/schema/equipment.js';
import { menu, menuItem } from '../db/schema/menus.js';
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
  EquipmentPaginationQueryDto,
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
  isOverdue,
  lastPerformedAtSql,
  MAINTENANCE_REMINDER_DAYS,
  menuItemIdsSql,
  servingsReachedSql,
  servingsSinceLastSql,
} from './maintenance-due.js';

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

// Postgres 把超過 63 bytes 的約束名稱截斷
const TASK_MENU_ITEM_FK =
  'equipment_maintenance_task_menu_item_menu_item_id_menu_item_id_';
const TASK_MENU_ITEM_TASK_FK =
  'equipment_maintenance_task_menu_item_task_id_equipment_maintena';

const rejectMissingLinkTarget = (error: unknown): never => {
  if (isForeignKeyViolation(error) && pgConstraint(error) === TASK_MENU_ITEM_FK)
    throw badRequestError('equipmentMenuItemNotFound');
  return notFoundOnForeignKeyViolation(
    'equipmentMaintenanceTaskNotFound',
    TASK_MENU_ITEM_TASK_FK,
  )(error);
};

@Injectable()
export class EquipmentService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    {
      limit = 10,
      offset = 0,
      quickFilterValue,
    }: EquipmentPaginationQueryDto = {},
    now = new Date(),
  ): Promise<EquipmentListResponseDto> {
    const quickFilter = `%${escapeLike(quickFilterValue ?? '')}%`;
    const where = and(
      eq(equipment.organizationId, organizationId),
      quickFilterValue
        ? or(
            ilike(equipment.name, quickFilter),
            ilike(equipment.brand, quickFilter),
            ilike(equipment.model, quickFilter),
            ilike(
              sql`to_char(${equipment.purchasedOn}, 'YYYY/MM/DD')`,
              quickFilter,
            ),
            ilike(equipment.note, quickFilter),
            ilike(localTimeText(equipment.createdAt), quickFilter),
            ilike(localTimeText(equipment.updatedAt), quickFilter),
          )
        : undefined,
    );
    const hasOverdueTask = exists(
      this.db
        .select({ id: equipmentMaintenanceTask.id })
        .from(equipmentMaintenanceTask)
        .where(
          and(
            eq(equipmentMaintenanceTask.equipmentId, equipment.id),
            or(lte(dueAtSql(), utcTimestampParam(now)), servingsReachedSql()),
          ),
        ),
    );

    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(equipment)
        .where(where)
        .orderBy(desc(hasOverdueTask), asc(equipment.name), asc(equipment.id))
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
        intervalServings: equipmentMaintenanceTask.intervalServings,
        lastPerformedAt: lastPerformedAtSql(),
        dueAt: dueAtSql(),
        servingsSinceLast: servingsSinceLastSql(),
      })
      .from(equipmentMaintenanceTask)
      .innerJoin(
        equipment,
        eq(equipment.id, equipmentMaintenanceTask.equipmentId),
      )
      .where(
        and(
          eq(equipment.organizationId, organizationId),
          or(
            lt(
              dueAtSql(),
              utcTimestampParam(
                new Date(
                  platformMidnight(now.getTime()) + (withinDays + 1) * DAY_MS,
                ),
              ),
            ),
            servingsReachedSql(),
          ),
        ),
      )
      .orderBy(
        desc(servingsReachedSql()),
        sql`${dueAtSql()} asc nulls first`,
        asc(equipmentMaintenanceTask.id),
      );

    return rows.map((row) => ({ ...row, overdue: isOverdue(row, now) }));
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
    {
      name,
      intervalDays = null,
      intervalServings = null,
      menuItemIds = [],
    }: CreateEquipmentMaintenanceTaskDto,
  ): Promise<EquipmentMaintenanceTaskResponseDto> {
    await this.findEquipment(organizationId, equipmentId);
    this.assertIntervals({ intervalDays, intervalServings, menuItemIds });
    await this.assertOwnMenuItems(this.db, organizationId, menuItemIds);

    const id = randomUUID();
    await this.db.transaction(async (tx) => {
      await tx
        .insert(equipmentMaintenanceTask)
        .values({
          id,
          equipmentId,
          name,
          intervalDays,
          intervalServings,
          sortOrder: sql`(select coalesce(max(${equipmentMaintenanceTask.sortOrder}) + 1, 0) from ${equipmentMaintenanceTask} where ${equipmentMaintenanceTask.equipmentId} = ${equipmentId})`,
        })
        .catch(
          notFoundOnForeignKeyViolation(
            'equipmentNotFound',
            'equipment_maintenance_task_equipment_id_equipment_id_fk',
          ),
        );
      await this.replaceMenuItems(tx, id, menuItemIds);
    });

    return this.findTask(equipmentId, id);
  }

  async updateTask(
    organizationId: string,
    equipmentId: string,
    taskId: string,
    {
      name,
      intervalDays,
      intervalServings,
      menuItemIds,
    }: UpdateEquipmentMaintenanceTaskDto,
  ): Promise<EquipmentMaintenanceTaskResponseDto> {
    await this.findEquipment(organizationId, equipmentId);

    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          intervalDays: equipmentMaintenanceTask.intervalDays,
          intervalServings: equipmentMaintenanceTask.intervalServings,
        })
        .from(equipmentMaintenanceTask)
        .where(this.ownTask(equipmentId, taskId))
        .for('update');
      if (!current) throw notFoundError('equipmentMaintenanceTaskNotFound');

      this.assertIntervals({
        intervalDays:
          intervalDays === undefined ? current.intervalDays : intervalDays,
        intervalServings:
          intervalServings === undefined
            ? current.intervalServings
            : intervalServings,
        menuItemIds:
          menuItemIds ??
          (
            await tx
              .select({ id: equipmentMaintenanceTaskMenuItem.menuItemId })
              .from(equipmentMaintenanceTaskMenuItem)
              .where(eq(equipmentMaintenanceTaskMenuItem.taskId, taskId))
          ).map(({ id }) => id),
      });
      if (menuItemIds)
        await this.assertOwnMenuItems(tx, organizationId, menuItemIds);

      await tx
        .update(equipmentMaintenanceTask)
        .set({ name, intervalDays, intervalServings, updatedAt: new Date() })
        .where(this.ownTask(equipmentId, taskId));
      if (menuItemIds) await this.replaceMenuItems(tx, taskId, menuItemIds);
    });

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
    await this.assertTask(equipmentId, taskId);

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
    await this.assertTask(equipmentId, taskId);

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

  async removeLog(
    organizationId: string,
    equipmentId: string,
    taskId: string,
    id: string,
  ): Promise<void> {
    await this.findEquipment(organizationId, equipmentId);
    await this.assertTask(equipmentId, taskId);

    const deleted = await this.db
      .delete(equipmentMaintenanceLog)
      .where(
        and(
          eq(equipmentMaintenanceLog.taskId, taskId),
          eq(equipmentMaintenanceLog.id, id),
        ),
      )
      .returning({ id: equipmentMaintenanceLog.id });
    if (!deleted.length) throw notFoundError('equipmentMaintenanceLogNotFound');
  }

  private assertIntervals({
    intervalDays,
    intervalServings,
    menuItemIds,
  }: {
    intervalDays: number | null;
    intervalServings: number | null;
    menuItemIds: string[];
  }) {
    if (intervalDays === null && intervalServings === null)
      throw badRequestError('equipmentMaintenanceIntervalRequired');
    if (intervalServings !== null && !menuItemIds.length)
      throw badRequestError('equipmentMaintenanceMenuItemsRequired');
  }

  private async assertOwnMenuItems(
    db: DrizzleDB | Tx,
    organizationId: string,
    menuItemIds: string[],
  ) {
    if (!menuItemIds.length) return;

    const [{ total }] = await db
      .select({ total: count() })
      .from(menuItem)
      .innerJoin(menu, eq(menu.id, menuItem.menuId))
      .where(
        and(
          eq(menu.organizationId, organizationId),
          inArray(menuItem.id, menuItemIds),
        ),
      );
    if (total !== menuItemIds.length)
      throw badRequestError('equipmentMenuItemNotFound');
  }

  private async replaceMenuItems(
    tx: Tx,
    taskId: string,
    menuItemIds: string[],
  ) {
    await tx
      .delete(equipmentMaintenanceTaskMenuItem)
      .where(
        and(
          eq(equipmentMaintenanceTaskMenuItem.taskId, taskId),
          menuItemIds.length
            ? notInArray(
                equipmentMaintenanceTaskMenuItem.menuItemId,
                menuItemIds,
              )
            : undefined,
        ),
      );
    if (menuItemIds.length)
      await tx
        .insert(equipmentMaintenanceTaskMenuItem)
        .values(
          menuItemIds.map((menuItemId) => ({
            id: randomUUID(),
            taskId,
            menuItemId,
          })),
        )
        .onConflictDoNothing()
        .catch(rejectMissingLinkTarget);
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

  private async assertTask(equipmentId: string, taskId: string) {
    const [row] = await this.db
      .select({ id: equipmentMaintenanceTask.id })
      .from(equipmentMaintenanceTask)
      .where(this.ownTask(equipmentId, taskId));
    if (!row) throw notFoundError('equipmentMaintenanceTaskNotFound');
  }

  private async selectTasks(
    where: SQL | undefined,
  ): Promise<EquipmentMaintenanceTaskResponseDto[]> {
    const rows = await this.db
      .select({
        ...getTableColumns(equipmentMaintenanceTask),
        menuItemIds: menuItemIdsSql(),
        lastPerformedAt: lastPerformedAtSql(),
        dueAt: dueAtSql(),
        servingsSinceLast: servingsSinceLastSql(),
      })
      .from(equipmentMaintenanceTask)
      .where(where)
      .orderBy(
        asc(equipmentMaintenanceTask.sortOrder),
        asc(equipmentMaintenanceTask.id),
      );
    const now = new Date();

    return rows.map((row) => ({ ...row, overdue: isOverdue(row, now) }));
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
