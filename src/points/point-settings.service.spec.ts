import { PGlite } from '@electric-sql/pglite';
import { Reflector } from '@nestjs/core';
import {
  BadRequestException,
  ValidationPipe,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq } from 'drizzle-orm';
import { from, lastValueFrom } from 'rxjs';

import { createPGlite } from '../../test/pglite.js';
import { AuditInterceptor } from '../common/interceptors/audit.interceptor.js';
import * as schema from '../db/schema/index.js';
import { auditLog } from '../db/schema/audit.js';
import { order } from '../db/schema/orders.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { pointsSnapshotOf } from '../orders/points-snapshot.js';

import { AdminPointSettingsController } from './admin-point-settings.controller.js';
import { UpdatePointSettingDto } from './dto/update-point-setting.dto.js';
import { PointSettingsService } from './point-settings.service.js';

describe('PointSettingsService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: PointSettingsService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PointSettingsService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec(
      `truncate audit_log, "order", organization cascade;
       update point_setting set amount_per_point = null, points_enabled_at = null, accounting_value_per_point = null`,
    );
  });

  it('沒有啟用的門市時 migration 留下一列空設定', async () => {
    await expect(service.get()).resolves.toMatchObject({
      id: 'brand',
      amountPerPoint: null,
      pointsEnabledAt: null,
    });
  });

  it('只更新會計價值，回傳全品牌固定的每 50 元 1 點', async () => {
    await expect(
      service.update({ accountingValuePerPoint: 0.5 }),
    ).resolves.toStrictEqual({
      accountingValuePerPoint: '0.50',
      amountPerPoint: 50,
      currency: 'TWD',
      id: 'brand',
      updatedAt: expect.any(Date),
    });
    await expect(service.getResponse()).resolves.toMatchObject({
      accountingValuePerPoint: '0.50',
      amountPerPoint: 50,
    });
  });

  it('點數設定不再接受 amountPerPoint', async () => {
    const pipe = new ValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      whitelist: true,
    });

    await expect(
      pipe.transform(
        { accountingValuePerPoint: 0.5, amountPerPoint: 30 },
        { metatype: UpdatePointSettingDto, type: 'body' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('公開設定只回全品牌固定的每點金額', () => {
    expect(service.getPublic()).toStrictEqual({
      amountPerPoint: 50,
      currency: 'TWD',
    });
  });

  it('付款時的訂單快照寫入每 50 元 1 點', async () => {
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('org', 'biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status)
       values ('o1', '{"name":"客人"}', 'pickup', '1', 'Cash', 'org', 100, 'OrderPaymentDue')`,
    );

    await db
      .update(order)
      .set(pointsSnapshotOf('TWD'))
      .where(eq(order.id, 'o1'));

    expect(
      await db.query.order.findFirst({
        columns: { amountPerPoint: true },
      }),
    ).toEqual({ amountPerPoint: '50.00' });
  });

  it('PATCH 寫入平台層的異動紀錄', async () => {
    const interceptor = new AuditInterceptor(
      new Reflector(),
      db as unknown as DrizzleDB,
    );
    const request = {
      body: { accountingValuePerPoint: 0.4 },
      method: 'PATCH',
      params: {},
      user: { id: 'admin', name: '管理員', email: 'admin@example.com' },
    };
    const handler: unknown = Reflect.get(
      AdminPointSettingsController.prototype,
      'update',
    );
    const context = {
      getClass: () => AdminPointSettingsController,
      getHandler: () => handler,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    const next: CallHandler = {
      handle: () => from(service.update({ accountingValuePerPoint: 0.4 })),
    };

    await lastValueFrom(interceptor.intercept(context, next));

    await vi.waitFor(async () =>
      expect(await db.select().from(auditLog)).toEqual([
        expect.objectContaining({
          action: 'update',
          organizationId: null,
          resource: 'pointSetting',
          resourceId: 'brand',
          changes: expect.objectContaining({
            accountingValuePerPoint: { before: null, after: '0.40' },
          }),
        }),
      ]),
    );
  });

  it('沒有設定列時讀取與更新都回帶代碼的 404', async () => {
    await client.exec('begin; delete from point_setting');
    try {
      for (const run of [() => service.get(), () => service.update({})])
        await expect(run()).rejects.toMatchObject({
          response: { code: 'settingNotFound', error: 'Not Found' },
          status: 404,
        });
    } finally {
      await client.exec('rollback');
    }
  });
});
