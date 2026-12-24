import {
  BadRequestException,
  NotFoundException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { from, lastValueFrom } from 'rxjs';

import { createPGlite } from '../../test/pglite.js';
import { AuditInterceptor } from '../common/interceptors/audit.interceptor.js';
import { pgConstraint } from '../common/utils/pg-errors.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';

import { EquipmentController } from './equipment.controller.js';
import { EquipmentService } from './equipment.service.js';

describe('EquipmentService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: EquipmentService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new EquipmentService(db as unknown as DrizzleDB);
    await client.exec(
      `insert into "user" (id, name, first_name, email, lang) values ('staff', 'Staff', 'Staff', 'staff@example.com', 'zh-TW');`,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(`
      truncate audit_log, deleted_record, organization cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('cafe', 'Cafe', 'cafe', now(), 'TW', '桃園市', '大園區', '中正東路一段');
    `);
  });

  const codeOf = async (promise: Promise<unknown>) => {
    const error = await promise.catch((caught: unknown) => caught);

    return {
      error,
      response: (error as NotFoundException).getResponse(),
    };
  };

  it('列表只列自己門市的設備，依名稱排序並附保養項目', async () => {
    const grinder = await service.create('biru', {
      name: '磨豆機',
      brand: 'Mahlkönig',
      purchasedOn: '2026-01-31',
    });
    const espresso = await service.create('biru', { name: '咖啡機' });
    await service.create('cafe', { name: '別店' });
    const rinse = await service.createTask('biru', espresso.id, {
      name: '清洗沖煮頭',
      intervalDays: 1,
    });

    expect(grinder).toMatchObject({
      organizationId: 'biru',
      brand: 'Mahlkönig',
      model: null,
      purchasedOn: '2026-01-31',
      note: null,
      tasks: [],
    });
    await expect(service.findAll('biru')).resolves.toEqual({
      data: [Object.assign(espresso, { tasks: [rinse] }), grinder],
      total: 2,
    });
    await expect(
      service.findAll('biru', { limit: 1, offset: 1 }),
    ).resolves.toEqual({ data: [grinder], total: 2 });
  });

  it.each([
    ['磨豆', ['磨豆機']],
    ['mahl', ['磨豆機']],
    ['EK43', ['磨豆機']],
    ['2026/01/31', ['磨豆機']],
    ['吧台', ['咖啡機', '磨豆機']],
    ['2026/03/02 00:30', ['冰箱']],
    ['%', []],
  ])('快速搜尋「%s」只列出符合的設備', async (quickFilterValue, names) => {
    await service.create('biru', {
      name: '磨豆機',
      brand: 'Mahlkönig',
      model: 'EK43',
      purchasedOn: '2026-01-31',
      note: '吧台左側',
    });
    await service.create('biru', { name: '咖啡機', note: '吧台右側' });
    const { id } = await service.create('biru', { name: '冰箱' });
    await client.exec(
      `update equipment set created_at = '2026-03-01 16:30:00' where id = '${id}'`,
    );
    await service.create('cafe', { name: '磨豆機', note: '吧台' });

    const { data, total } = await service.findAll('biru', { quickFilterValue });

    expect(data.map(({ name }) => name)).toEqual(names);
    expect(total).toBe(names.length);
  });

  it('有項目逾期的設備排在最前面，換頁後順序一致', async () => {
    for (const name of ['A', 'B', 'C']) await service.create('biru', { name });
    const { data } = await service.findAll('biru');
    const task = await service.createTask('biru', data[2].id, {
      name: '更換濾心',
      intervalDays: 30,
    });
    await service.createTask('biru', data[1].id, {
      name: '清潔',
      intervalDays: 30,
    });
    await client.exec(
      `update equipment_maintenance_task set created_at = now() - interval '31 days' where id = '${task.id}'`,
    );

    const namesOf = async (offset: number) =>
      (await service.findAll('biru', { limit: 2, offset })).data.map(
        ({ name }) => name,
      );
    expect([await namesOf(0), await namesOf(2)]).toEqual([['C', 'A'], ['B']]);
  });

  it('修改只動帶上的欄位，null 清空選填欄位', async () => {
    const created = await service.create('biru', {
      name: '咖啡機',
      brand: 'La Marzocco',
      model: 'Linea',
    });

    await expect(
      service.update('biru', created.id, { brand: null, note: '二手' }),
    ).resolves.toMatchObject({
      name: '咖啡機',
      brand: null,
      model: 'Linea',
      note: '二手',
    });
  });

  it('新的保養項目排在最後，列表依排序列出', async () => {
    const machine = await service.create('biru', { name: '咖啡機' });

    const first = await service.createTask('biru', machine.id, {
      name: '清洗沖煮頭',
      intervalDays: 1,
    });
    const second = await service.createTask('biru', machine.id, {
      name: '更換濾水器',
      intervalDays: 180,
    });
    const updated = await service.updateTask('biru', machine.id, first.id, {
      intervalDays: 2,
    });

    expect([first.sortOrder, second.sortOrder]).toEqual([0, 1]);
    expect(updated).toMatchObject({ name: '清洗沖煮頭', intervalDays: 2 });
    await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
      tasks: [{ id: first.id }, { id: second.id }],
    });

    await service.removeTask('biru', machine.id, first.id);
    await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
      tasks: [{ id: second.id }],
    });
  });

  it('別店的設備與別台設備的保養項目當作不存在', async () => {
    const other = await service.create('cafe', { name: '別店' });
    const otherTask = await service.createTask('cafe', other.id, {
      name: '清洗',
      intervalDays: 1,
    });
    const own = await service.create('biru', { name: '咖啡機' });

    for (const attempt of [
      service.update('biru', other.id, { name: '改名' }),
      service.update('biru', other.id, {}),
      service.remove('biru', other.id),
      service.createTask('biru', other.id, { name: '清洗', intervalDays: 1 }),
      service.updateTask('biru', other.id, otherTask.id, { name: '改名' }),
      service.removeTask('biru', other.id, otherTask.id),
      service.findLogs('biru', other.id, otherTask.id),
      service.createLog('biru', other.id, otherTask.id, 'staff', {}),
    ]) {
      const { error, response } = await codeOf(attempt);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(response).toMatchObject({ code: 'equipmentNotFound' });
    }

    for (const attempt of [
      service.updateTask('biru', own.id, otherTask.id, { name: '改名' }),
      service.removeTask('biru', own.id, otherTask.id),
      service.findLogs('biru', own.id, otherTask.id),
      service.createLog('biru', own.id, otherTask.id, 'staff', {}),
    ]) {
      const { error, response } = await codeOf(attempt);
      expect(error).toBeInstanceOf(NotFoundException);
      expect(response).toMatchObject({
        code: 'equipmentMaintenanceTaskNotFound',
      });
    }

    await expect(service.findOne('cafe', other.id)).resolves.toMatchObject({
      name: '別店',
      tasks: [{ name: '清洗' }],
    });
  });

  it('檢查之後、寫入之前上層剛被刪除時回 404 而不是 500', async () => {
    const machine = await service.create('biru', { name: '咖啡機' });
    const task = await service.createTask('biru', machine.id, {
      name: '清洗',
      intervalDays: 1,
    });
    const passChecks = (name: 'findEquipment' | 'findTask') =>
      vi
        .spyOn(service as unknown as Record<typeof name, () => unknown>, name)
        .mockResolvedValue(undefined);
    const restores = [passChecks('findEquipment'), passChecks('findTask')];
    try {
      await service.remove('biru', machine.id);

      for (const [attempt, code] of [
        [
          service.createTask('biru', machine.id, {
            name: '除垢',
            intervalDays: 30,
          }),
          'equipmentNotFound',
        ],
        [
          service.createLog('biru', machine.id, task.id, 'staff', {}),
          'equipmentMaintenanceTaskNotFound',
        ],
      ] as const) {
        const { error, response } = await codeOf(attempt);
        expect(error).toBeInstanceOf(NotFoundException);
        expect(response).toMatchObject({ code });
      }
    } finally {
      for (const spy of restores) spy.mockRestore();
    }
  });

  it('操作者帳號不存在的寫入錯誤不會被當成保養項目不存在', async () => {
    const machine = await service.create('biru', { name: '咖啡機' });
    const task = await service.createTask('biru', machine.id, {
      name: '清洗',
      intervalDays: 1,
    });

    const error = await service
      .createLog('biru', machine.id, task.id, 'ghost', {})
      .catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(NotFoundException);
    expect(pgConstraint(error)).toBe(
      'equipment_maintenance_log_performed_by_user_id_fk',
    );
  });

  describe('完成保養', () => {
    const setup = async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const task = await service.createTask('biru', machine.id, {
        name: '清洗沖煮頭',
        intervalDays: 1,
      });

      return { machine, task };
    };

    it('記下操作者，項目帶最近一次完成時間', async () => {
      const { machine, task } = await setup();

      const earlier = await service.createLog(
        'biru',
        machine.id,
        task.id,
        'staff',
        { performedAt: '2026-11-01T09:00:00+08:00', note: '換墊圈' },
      );
      const latest = await service.createLog(
        'biru',
        machine.id,
        task.id,
        'staff',
        {},
      );

      expect(earlier).toMatchObject({
        taskId: task.id,
        performedAt: new Date('2026-11-01T01:00:00Z'),
        performedBy: 'staff',
        performedByName: 'Staff',
        performedByEmail: 'staff@example.com',
        note: '換墊圈',
      });
      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: task.id, lastPerformedAt: latest.performedAt }],
      });
      await expect(
        service.findLogs('biru', machine.id, task.id, { limit: 1 }),
      ).resolves.toEqual({ data: [latest], total: 2 });
    });

    it('刪除登記錯的紀錄後，下次保養回到依前一次計算', async () => {
      const { machine, task } = await setup();
      const earlier = await service.createLog(
        'biru',
        machine.id,
        task.id,
        'staff',
        { performedAt: '2026-11-01T09:00:00+08:00' },
      );
      const mistaken = await service.createLog(
        'biru',
        machine.id,
        task.id,
        'staff',
        {},
      );

      await service.removeLog('biru', machine.id, task.id, mistaken.id);

      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [
          {
            lastPerformedAt: earlier.performedAt,
            dueAt: new Date('2026-11-02T01:00:00Z'),
          },
        ],
      });
      await expect(
        service.findLogs('biru', machine.id, task.id),
      ).resolves.toEqual({ data: [earlier], total: 1 });
    });

    it('別店、別的項目或已刪除的紀錄不能刪', async () => {
      const { machine, task } = await setup();
      const other = await service.createTask('biru', machine.id, {
        name: '除垢',
        intervalDays: 30,
      });
      const log = await service.createLog(
        'biru',
        machine.id,
        task.id,
        'staff',
        {},
      );

      const cases = [
        [
          service.removeLog('cafe', machine.id, task.id, log.id),
          'equipmentNotFound',
        ],
        [
          service.removeLog('biru', machine.id, other.id, log.id),
          'equipmentMaintenanceLogNotFound',
        ],
        [
          service.removeLog('biru', machine.id, task.id, 'missing'),
          'equipmentMaintenanceLogNotFound',
        ],
      ] as const;
      for (const [promise, code] of cases)
        expect((await codeOf(promise)).response).toMatchObject({ code });

      await expect(
        service.findLogs('biru', machine.id, task.id),
      ).resolves.toMatchObject({ total: 1 });
    });

    it('每個項目各自帶自己的最近完成時間，沒有紀錄的為 null', async () => {
      const { machine, task } = await setup();
      const descale = await service.createTask('biru', machine.id, {
        name: '除垢',
        intervalDays: 30,
      });
      const untouched = await service.createTask('biru', machine.id, {
        name: '換濾芯',
        intervalDays: 90,
      });
      await service.createLog('biru', machine.id, task.id, 'staff', {
        performedAt: '2026-11-02T09:00:00+08:00',
      });
      await service.createLog('biru', machine.id, descale.id, 'staff', {
        performedAt: '2026-10-01T09:00:00+08:00',
      });

      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [
          { id: task.id, lastPerformedAt: new Date('2026-11-02T01:00:00Z') },
          { id: descale.id, lastPerformedAt: new Date('2026-10-01T01:00:00Z') },
          { id: untouched.id, lastPerformedAt: null },
        ],
      });
    });

    it('操作者帳號刪除後紀錄保留，姓名與 email 為 null', async () => {
      const { machine, task } = await setup();
      await client.exec(
        `insert into "user" (id, name, first_name, email, lang) values ('gone', 'Gone', 'Gone', 'gone@example.com', 'zh-TW');`,
      );
      await service.createLog('biru', machine.id, task.id, 'gone', {});

      await client.exec(`delete from "user" where id = 'gone';`);

      await expect(
        service.findLogs('biru', machine.id, task.id),
      ).resolves.toMatchObject({
        data: [
          { performedBy: null, performedByName: null, performedByEmail: null },
        ],
      });
    });

    it('完成時間晚於現在時回 400 equipmentMaintenanceInFuture', async () => {
      const { machine, task } = await setup();

      const { error, response } = await codeOf(
        service.createLog('biru', machine.id, task.id, 'staff', {
          performedAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      );

      expect(error).toBeInstanceOf(BadRequestException);
      expect(response).toMatchObject({ code: 'equipmentMaintenanceInFuture' });
    });

    it('刪除設備連同保養項目與紀錄擷取到同一批刪除紀錄', async () => {
      const { machine, task } = await setup();
      await service.createLog('biru', machine.id, task.id, 'staff', {});

      await service.remove('biru', machine.id);

      const rows = await db.select().from(schema.deletedRecord);
      expect(rows.map(({ tableName }) => tableName).sort()).toEqual([
        'equipment',
        'equipment_maintenance_log',
        'equipment_maintenance_task',
      ]);
      expect(new Set(rows.map(({ batchId }) => batchId)).size).toBe(1);
    });

    it('完成保養寫一筆保養紀錄的異動紀錄', async () => {
      const { machine, task } = await setup();
      const interceptor = new AuditInterceptor(
        new Reflector(),
        db as unknown as DrizzleDB,
      );
      const request = {
        body: {},
        method: 'POST',
        organizationId: 'biru',
        params: {
          organizationSlug: 'biru',
          equipmentId: machine.id,
          taskId: task.id,
        },
        user: { id: 'staff', name: 'Staff', email: 'staff@example.com' },
      };
      const handler: unknown = Reflect.get(
        EquipmentController.prototype,
        'createLog',
      );
      const context = {
        getClass: () => EquipmentController,
        getHandler: () => handler,
        getType: () => 'http',
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;
      const next: CallHandler = {
        handle: () =>
          from(service.createLog('biru', machine.id, task.id, 'staff', {})),
      };

      const log = await lastValueFrom(interceptor.intercept(context, next));

      await vi.waitFor(async () =>
        expect(await db.select().from(schema.auditLog)).toEqual([
          expect.objectContaining({
            action: 'create',
            resource: 'equipmentMaintenanceLog',
            resourceId: (log as { id: string }).id,
            resourceLabel: '清洗沖煮頭',
            ancestorIds: [machine.id, task.id],
          }),
        ]),
      );
    });
  });

  describe('到期', () => {
    const now = new Date('2026-12-09T04:00:00Z');

    const taskCreatedAt = (taskId: string, createdAt: string) =>
      client.query(
        `update equipment_maintenance_task set created_at = $2 where id = $1`,
        [taskId, createdAt],
      );

    it('到期時間為最近一次完成時間加上週期，沒有紀錄時從項目建立時間起算', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const rinse = await service.createTask('biru', machine.id, {
        name: '清洗沖煮頭',
        intervalDays: 1,
      });
      const descale = await service.createTask('biru', machine.id, {
        name: '除垢',
        intervalDays: 30,
      });
      await taskCreatedAt(rinse.id, '2026-10-01 00:00:00');
      await taskCreatedAt(descale.id, '2026-10-01 00:00:00');
      await service.createLog('biru', machine.id, rinse.id, 'staff', {
        performedAt: '2026-11-01T09:00:00+08:00',
      });
      await service.createLog('biru', machine.id, rinse.id, 'staff', {
        performedAt: '2026-11-03T09:00:00+08:00',
      });

      expect(rinse.dueAt).toEqual(
        new Date(rinse.createdAt.getTime() + 24 * 60 * 60 * 1000),
      );
      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [
          { id: rinse.id, dueAt: new Date('2026-11-04T01:00:00Z') },
          { id: descale.id, dueAt: new Date('2026-10-31T00:00:00Z') },
        ],
      });
    });

    it('列出已逾期與到台灣時間今天之後第 withinDays 天結束前到期的本店項目，依到期時間排序並標示逾期', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const grinder = await service.create('biru', { name: '磨豆機' });
      const other = await service.create('cafe', { name: '別店' });
      const tasks = {
        overdue: await service.createTask('biru', machine.id, {
          name: '除垢',
          intervalDays: 30,
        }),
        today: await service.createTask('biru', grinder.id, {
          name: '清豆槽',
          intervalDays: 1,
        }),
        soon: await service.createTask('biru', grinder.id, {
          name: '清刀盤',
          intervalDays: 7,
        }),
        edge: await service.createTask('biru', grinder.id, {
          name: '校正',
          intervalDays: 7,
        }),
        later: await service.createTask('biru', machine.id, {
          name: '換濾芯',
          intervalDays: 90,
        }),
        other: await service.createTask('cafe', other.id, {
          name: '清洗',
          intervalDays: 1,
        }),
      };
      await taskCreatedAt(tasks.overdue.id, '2026-11-01 00:00:00');
      await taskCreatedAt(tasks.today.id, '2026-12-08 15:00:00');
      await taskCreatedAt(tasks.soon.id, '2026-12-05 00:00:00');
      await taskCreatedAt(tasks.edge.id, '2026-12-09 16:00:00');
      await taskCreatedAt(tasks.later.id, '2026-12-01 00:00:00');
      await taskCreatedAt(tasks.other.id, '2026-11-01 00:00:00');

      await expect(service.findDue('biru', {}, now)).resolves.toEqual([
        {
          id: tasks.overdue.id,
          equipmentId: machine.id,
          equipmentName: '咖啡機',
          name: '除垢',
          intervalDays: 30,
          intervalServings: null,
          lastPerformedAt: null,
          dueAt: new Date('2026-12-01T00:00:00Z'),
          servingsSinceLast: null,
          overdue: true,
        },
        expect.objectContaining({
          id: tasks.today.id,
          dueAt: new Date('2026-12-09T15:00:00Z'),
          overdue: false,
        }),
        expect.objectContaining({
          id: tasks.soon.id,
          equipmentName: '磨豆機',
          dueAt: new Date('2026-12-12T00:00:00Z'),
          overdue: false,
        }),
      ]);
      await expect(
        service.findDue('biru', { withinDays: 0 }, now),
      ).resolves.toMatchObject([
        { id: tasks.overdue.id },
        { id: tasks.today.id },
      ]);
      await expect(
        service.findDue('biru', { withinDays: 365 }, now),
      ).resolves.toMatchObject([
        { id: tasks.overdue.id },
        { id: tasks.today.id },
        { id: tasks.soon.id },
        { id: tasks.edge.id },
        { id: tasks.later.id },
      ]);
    });
  });

  describe('使用量週期', () => {
    const now = new Date('2026-12-09T04:00:00Z');

    beforeEach(async () => {
      await client.exec(`
        insert into menu (id, organization_id, name) values
          ('biru-menu', 'biru', '{"zh-TW":"菜單"}'),
          ('cafe-menu', 'cafe', '{"zh-TW":"菜單"}');
        insert into catalog_item (id, name) values
          ('latte', '{"zh-TW":"拿鐵"}'),
          ('cake', '{"zh-TW":"蛋糕"}'),
          ('cafe-latte', '{"zh-TW":"拿鐵"}');
        insert into menu_item (id, menu_id, catalog_item_id) values
          ('latte', 'biru-menu', 'latte'),
          ('cake', 'biru-menu', 'cake'),
          ('cafe-latte', 'cafe-menu', 'cafe-latte');
      `);
    });

    let orderNumber = 0;
    const serve = async (
      status: string,
      readyAt: string | null,
      items: { menuItemId: string; quantity: number; addOns?: string[] }[],
      sellerId = 'biru',
    ) => {
      const orderId = `o${(orderNumber += 1)}`;
      await client.query(
        `insert into "order" (id, customer, mode, order_number, order_status, payment_method, seller_id, subtotal, ready_at) values ($1, '{"name":"客人"}', 'counter', $1, $2, 'Cash', $3, 100, $4)`,
        [orderId, status, sellerId, readyAt],
      );
      for (const [
        index,
        { menuItemId, quantity, addOns = [] },
      ] of items.entries())
        await client.query(
          `insert into order_item (id, order_id, menu_item_id, menu_item_name, order_quantity, unit_price, add_ons) values ($1, $2, $3, $3, $4, 100, $5)`,
          [
            `${orderId}-${index}`,
            orderId,
            menuItemId,
            quantity,
            JSON.stringify(
              addOns.map((addOnId) => ({
                menuItemId: addOnId,
                menuItemName: addOnId,
                unitPrice: '0',
                modifiers: [],
              })),
            ),
          ],
        );
    };

    const createdAt = (taskId: string, at: string) =>
      client.query(
        `update equipment_maintenance_task set created_at = $2 where id = $1`,
        [taskId, at],
      );

    it('只有使用量週期時沒有到期日，累計已出餐的計數品項（含加購）達到週期才逾期並排在清單最前面', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const filter = await service.createTask('biru', machine.id, {
        name: '換濾心',
        intervalServings: 4,
        menuItemIds: ['latte'],
      });
      const descale = await service.createTask('biru', machine.id, {
        name: '除垢',
        intervalDays: 30,
      });
      await createdAt(filter.id, '2026-12-01 00:00:00');
      await createdAt(descale.id, '2026-11-01 00:00:00');

      expect(filter).toMatchObject({
        intervalDays: null,
        intervalServings: 4,
        menuItemIds: ['latte'],
        dueAt: null,
        servingsSinceLast: 0,
        overdue: false,
      });
      expect(descale).toMatchObject({
        intervalServings: null,
        menuItemIds: [],
        servingsSinceLast: null,
      });

      await serve('OrderDelivered', '2026-12-02 01:00:00', [
        { menuItemId: 'latte', quantity: 2 },
        { menuItemId: 'cake', quantity: 5 },
      ]);
      await serve('OrderPickupAvailable', '2026-12-02 02:00:00', [
        { menuItemId: 'cake', quantity: 1, addOns: ['latte'] },
      ]);
      await expect(
        service.findDue('biru', { withinDays: 0 }, now),
      ).resolves.toMatchObject([{ id: descale.id }]);

      await serve('OrderDelivered', '2026-12-03 01:00:00', [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      await expect(
        service.findDue('biru', { withinDays: 0 }, now),
      ).resolves.toEqual([
        {
          id: filter.id,
          equipmentId: machine.id,
          equipmentName: '咖啡機',
          name: '換濾心',
          intervalDays: null,
          intervalServings: 4,
          lastPerformedAt: null,
          dueAt: null,
          servingsSinceLast: 4,
          overdue: true,
        },
        expect.objectContaining({ id: descale.id, overdue: true }),
      ]);
    });

    it('未出餐、取消、退貨、出餐時間早於這一輪與別店的訂單不計，完成保養後重新累計', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const filter = await service.createTask('biru', machine.id, {
        name: '換濾心',
        intervalServings: 10,
        menuItemIds: ['latte'],
      });
      await createdAt(filter.id, '2026-12-01 00:00:00');

      await serve('OrderProcessing', null, [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      await serve('OrderPaymentDue', null, [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      await serve('OrderReturned', '2026-12-02 01:00:00', [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      await serve('OrderCancelled', null, [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      await serve('OrderDelivered', '2026-11-30 01:00:00', [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      await serve(
        'OrderDelivered',
        '2026-12-02 01:00:00',
        [{ menuItemId: 'cafe-latte', quantity: 1 }],
        'cafe',
      );
      await serve('OrderDelivered', '2026-12-02 01:00:00', [
        { menuItemId: 'latte', quantity: 3 },
      ]);

      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: filter.id, servingsSinceLast: 3 }],
      });

      await service.createLog('biru', machine.id, filter.id, 'staff', {
        performedAt: '2026-12-03T00:00:00Z',
      });
      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: filter.id, servingsSinceLast: 0 }],
      });

      await serve('OrderDelivered', '2026-12-04 01:00:00', [
        { menuItemId: 'latte', quantity: 2 },
      ]);
      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: filter.id, servingsSinceLast: 2 }],
      });
    });

    it('只設份數週期、已達份數的設備在列表排最前面', async () => {
      await service.create('biru', { name: 'A' });
      const machine = await service.create('biru', { name: 'B' });
      const filter = await service.createTask('biru', machine.id, {
        name: '換濾心',
        intervalServings: 3,
        menuItemIds: ['latte'],
      });
      await createdAt(filter.id, '2026-12-01 00:00:00');
      const names = async () =>
        (await service.findAll('biru')).data.map(({ name }) => name);

      await serve('OrderDelivered', '2026-12-02 01:00:00', [
        { menuItemId: 'latte', quantity: 2 },
      ]);
      expect(await names()).toEqual(['A', 'B']);

      await serve('OrderDelivered', '2026-12-02 02:00:00', [
        { menuItemId: 'latte', quantity: 1 },
      ]);
      expect(await names()).toEqual(['B', 'A']);
    });

    it('已確認的部分退款扣回退掉的份數，主品項與加購一致，未確認的不扣', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const filter = await service.createTask('biru', machine.id, {
        name: '換濾心',
        intervalServings: 100,
        menuItemIds: ['latte'],
      });
      await createdAt(filter.id, '2026-12-01 00:00:00');
      await serve('OrderDelivered', '2026-12-02 01:00:00', [
        { menuItemId: 'latte', quantity: 3 },
        { menuItemId: 'cake', quantity: 2, addOns: ['latte'] },
      ]);
      const orderId = `o${orderNumber}`;
      await client.query(
        `insert into refund (id, order_id, amount, scope, channel, status, items) values
          ('confirmed', $1, 100, 'partial', 'manual', 'refunded', $2),
          ('pending', $1, 100, 'partial', 'manual', 'pending', $3)`,
        [
          orderId,
          JSON.stringify([
            { orderItemId: `${orderId}-0`, quantity: 1, amount: '100' },
            { orderItemId: `${orderId}-1`, quantity: 1, amount: '100' },
          ]),
          JSON.stringify([
            { orderItemId: `${orderId}-0`, quantity: 2, amount: '200' },
          ]),
        ],
      );

      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: filter.id, servingsSinceLast: 3 }],
      });
    });

    it('建立與只改計數品項時異動紀錄記下品項的增減', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const interceptor = new AuditInterceptor(
        new Reflector(),
        db as unknown as DrizzleDB,
      );
      const run = async (
        method: 'POST' | 'PATCH',
        params: Record<string, string>,
        call: () => Promise<{ id: string }>,
      ) => {
        const handler: unknown = Reflect.get(
          EquipmentController.prototype,
          method === 'POST' ? 'createTask' : 'updateTask',
        );
        const context = {
          getClass: () => EquipmentController,
          getHandler: () => handler,
          getType: () => 'http',
          switchToHttp: () => ({
            getRequest: () => ({
              body: {},
              method,
              organizationId: 'biru',
              params: {
                organizationSlug: 'biru',
                equipmentId: machine.id,
                ...params,
              },
              user: { id: 'staff', name: 'Staff', email: 'staff@example.com' },
            }),
          }),
        } as unknown as ExecutionContext;

        return (await lastValueFrom(
          interceptor.intercept(context, { handle: () => from(call()) }),
        )) as { id: string };
      };

      const task = await run('POST', {}, () =>
        service.createTask('biru', machine.id, {
          name: '換濾心',
          intervalServings: 100,
          menuItemIds: ['latte'],
        }),
      );
      await vi.waitFor(async () =>
        expect(await db.select().from(schema.auditLog)).toHaveLength(2),
      );
      await client.query(
        `update equipment_maintenance_task set updated_at = '2026-01-01 00:00:00' where id = $1`,
        [task.id],
      );
      await run('PATCH', { taskId: task.id }, () =>
        service.updateTask('biru', machine.id, task.id, {
          menuItemIds: ['cake'],
        }),
      );

      await vi.waitFor(async () =>
        expect(
          (await db.select().from(schema.auditLog)).map(
            ({ action, resource, resourceId, changes }) => ({
              action,
              resource,
              resourceId,
              menuItemId: (changes as Record<string, unknown>).menuItemId,
            }),
          ),
        ).toEqual(
          expect.arrayContaining([
            {
              action: 'create',
              resource: 'equipmentMaintenanceTask',
              resourceId: task.id,
              menuItemId: undefined,
            },
            {
              action: 'update',
              resource: 'equipmentMaintenanceTask',
              resourceId: task.id,
              menuItemId: { before: null, after: 'latte' },
            },
            {
              action: 'update',
              resource: 'equipmentMaintenanceTask',
              resourceId: task.id,
              menuItemId: { before: 'latte', after: null },
            },
            {
              action: 'update',
              resource: 'equipmentMaintenanceTask',
              resourceId: task.id,
              menuItemId: { before: null, after: 'cake' },
            },
          ]),
        ),
      );
      const logs = await db.select().from(schema.auditLog);
      expect(
        logs.filter(({ changes }) => changes && 'taskId' in changes),
      ).toEqual([]);
      const [after] = (await service.findOne('biru', machine.id)).tasks;
      expect(after.updatedAt.getTime()).toBeGreaterThan(
        new Date('2026-01-01T00:00:00Z').getTime(),
      );
    });

    it('兩種週期都設定時先到的先觸發', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const byDays = await service.createTask('biru', machine.id, {
        name: '除垢',
        intervalDays: 30,
        intervalServings: 1000,
        menuItemIds: ['latte'],
      });
      const byServings = await service.createTask('biru', machine.id, {
        name: '換濾心',
        intervalDays: 365,
        intervalServings: 1,
        menuItemIds: ['latte'],
      });
      const neither = await service.createTask('biru', machine.id, {
        name: '換墊圈',
        intervalDays: 365,
        intervalServings: 1000,
        menuItemIds: ['latte'],
      });
      for (const { id } of [byDays, byServings, neither])
        await createdAt(id, '2026-11-01 00:00:00');
      await serve('OrderDelivered', '2026-11-02 01:00:00', [
        { menuItemId: 'latte', quantity: 1 },
      ]);

      await expect(
        service.findDue('biru', { withinDays: 0 }, now),
      ).resolves.toMatchObject([
        {
          id: byServings.id,
          dueAt: new Date('2027-11-01T00:00:00Z'),
          servingsSinceLast: 1,
          overdue: true,
        },
        {
          id: byDays.id,
          dueAt: new Date('2026-12-01T00:00:00Z'),
          servingsSinceLast: 1,
          overdue: true,
        },
      ]);
    });

    it('拒絕沒有任何週期、使用量週期沒有計數品項，以及別店或不存在的品項', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const descale = await service.createTask('biru', machine.id, {
        name: '除垢',
        intervalDays: 30,
      });

      for (const [attempt, code] of [
        [
          service.createTask('biru', machine.id, { name: '除垢' }),
          'equipmentMaintenanceIntervalRequired',
        ],
        [
          service.updateTask('biru', machine.id, descale.id, {
            intervalDays: null,
          }),
          'equipmentMaintenanceIntervalRequired',
        ],
        [
          service.createTask('biru', machine.id, {
            name: '換濾心',
            intervalServings: 100,
          }),
          'equipmentMaintenanceMenuItemsRequired',
        ],
        [
          service.updateTask('biru', machine.id, descale.id, {
            intervalServings: 100,
          }),
          'equipmentMaintenanceMenuItemsRequired',
        ],
        [
          service.createTask('biru', machine.id, {
            name: '換濾心',
            intervalServings: 100,
            menuItemIds: ['latte', 'cafe-latte'],
          }),
          'equipmentMenuItemNotFound',
        ],
        [
          service.updateTask('biru', machine.id, descale.id, {
            menuItemIds: ['missing'],
          }),
          'equipmentMenuItemNotFound',
        ],
      ] as const) {
        const { error, response } = await codeOf(attempt);
        expect(error).toBeInstanceOf(BadRequestException);
        expect(response).toMatchObject({ code });
      }

      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: descale.id, intervalDays: 30, menuItemIds: [] }],
      });
      const violation = await client
        .query(`update equipment_maintenance_task set interval_days = null`)
        .catch((caught: unknown) => caught);
      expect(violation).toMatchObject({
        constraint: 'equipment_maintenance_task_interval_required',
      });
    });

    it('改成只有使用量週期並整組取代計數品項', async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const task = await service.createTask('biru', machine.id, {
        name: '換濾心',
        intervalDays: 30,
        intervalServings: 100,
        menuItemIds: ['latte'],
      });

      await expect(
        service.updateTask('biru', machine.id, task.id, {
          intervalDays: null,
          menuItemIds: ['cake', 'latte'],
        }),
      ).resolves.toMatchObject({
        intervalDays: null,
        intervalServings: 100,
        menuItemIds: ['cake', 'latte'],
        dueAt: null,
      });
      await expect(
        service.updateTask('biru', machine.id, task.id, {
          menuItemIds: ['cake'],
        }),
      ).resolves.toMatchObject({ menuItemIds: ['cake'] });
    });
  });

  describe('還原', () => {
    const actor = { id: 'staff', name: 'Staff', email: 'staff@example.com' };
    const ownerScope = { organizationId: 'biru', role: 'owner', closed: false };
    const deletedRecords = () =>
      new DeletedRecordsService(
        db as unknown as DrizzleDB,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { emit: vi.fn() } as unknown as EventEmitter2,
        {} as never,
        {} as never,
        {} as never,
      );

    const withHistory = async () => {
      const machine = await service.create('biru', { name: '咖啡機' });
      const task = await service.createTask('biru', machine.id, {
        name: '清洗沖煮頭',
        intervalDays: 1,
      });
      await service.createLog('biru', machine.id, task.id, 'staff', {});

      return { machine, task };
    };

    it('門市 owner 能列出並還原連同保養項目與紀錄刪除的設備', async () => {
      const { machine, task } = await withHistory();
      await service.remove('biru', machine.id);
      const restorer = deletedRecords();

      const { data } = await restorer.list({}, ownerScope);
      expect(data).toMatchObject([
        { tableName: 'equipment', canRestore: true, restoreBlockedBy: null },
      ]);

      await restorer.restore([data[0].batchId], actor, ownerScope);

      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: task.id, lastPerformedAt: expect.any(Date) }],
      });
      await expect(
        service.findLogs('biru', machine.id, task.id),
      ).resolves.toMatchObject({ total: 1 });
    });

    it('單獨刪除的保養項目連同紀錄與計數品項可由本店能管理設備的成員還原', async () => {
      const { machine, task } = await withHistory();
      await client.exec(`
        insert into menu (id, organization_id, name) values ('biru-menu', 'biru', '{"zh-TW":"菜單"}');
        insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
        insert into menu_item (id, menu_id, catalog_item_id) values ('latte', 'biru-menu', 'latte');
      `);
      await service.updateTask('biru', machine.id, task.id, {
        menuItemIds: ['latte'],
      });
      await service.removeTask('biru', machine.id, task.id);
      const restorer = deletedRecords();

      await expect(
        restorer.list({}, { ...ownerScope, organizationId: 'cafe' }),
      ).resolves.toMatchObject({ data: [], total: 0 });
      await expect(
        restorer.list({}, { ...ownerScope, role: 'member' }),
      ).resolves.toMatchObject({ data: [], total: 0 });
      const { data } = await restorer.list(
        {},
        { ...ownerScope, role: 'admin' },
      );
      expect(data).toMatchObject([
        {
          tableName: 'equipment_maintenance_task',
          canRestore: true,
          restoreBlockedBy: null,
        },
      ]);

      await restorer.restore([data[0].batchId], actor, {
        ...ownerScope,
        role: 'admin',
      });

      await expect(
        service.findLogs('biru', machine.id, task.id),
      ).resolves.toMatchObject({ total: 1 });
      await expect(service.findOne('biru', machine.id)).resolves.toMatchObject({
        tasks: [{ id: task.id, menuItemIds: ['latte'] }],
      });
    });
  });
});
