import type { PGlite } from '@electric-sql/pglite';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  SERVICE_CALL_CREATED_EVENT,
  SERVICE_CALL_UPDATED_EVENT,
} from '../events/service-call.event.js';
import { issueOrderQrSession } from '../orders/order-qr-token.js';

import { ServiceCallsService } from './service-calls.service.js';

const OPEN_AT = new Date('2026-12-16T04:00:00Z');
const CLOSED_AT = new Date('2026-12-16T19:00:00Z');
const after = (minutes: number, from = OPEN_AT) =>
  new Date(from.getTime() + minutes * 60_000);

const scanned = (organizationId: string, tableNumber: number) =>
  issueOrderQrSession(
    organizationId,
    `secret-${organizationId}`,
    'dineIn',
    tableNumber,
  ).value;

describe('ServiceCallsService（PGlite）', () => {
  let client: PGlite;
  let service: ServiceCallsService;
  const emit = vi.fn();

  const call = (tableNumber = 3, now = OPEN_AT) =>
    service.create('biru', scanned('org', tableNumber), 'assistance', now);
  const activeId = async () => (await service.findActive('org'))[0].id;

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new ServiceCallsService(
      db as unknown as DrizzleDB,
      { emit } as unknown as EventEmitter2,
    );
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 07:00-22:00'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段', null);
      delete from organization_qr_secret;
      insert into organization_qr_secret (organization_id, secret) values ('org', 'secret-org'), ('other', 'secret-other');
      insert into "user" (id, name, first_name, email) values
        ('amy', 'Amy', 'Amy', 'amy@example.com'), ('ben', 'Ben', 'Ben', 'ben@example.com');
      ${diningTablesSql('org', 3)}
      ${diningTablesSql('other', 9)}
      insert into store_layout (organization_id, data) values
        ('org', '{"items":[{"floor":"upper","tableNumber":3}],"seats":[]}');
    `);
  }, 120_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    vi.clearAllMocks();
    await client.exec('delete from service_call');
  });

  it('呼叫只出現在該門市的看板，帶桌號與樓層', async () => {
    await expect(call()).resolves.toEqual({
      calls: [{ status: 'pending', type: 'assistance' }],
      isOpen: true,
      tableNumber: 3,
    });

    await expect(service.findActive('org')).resolves.toMatchObject([
      {
        acceptedByName: null,
        createdAt: OPEN_AT,
        floor: 'upper',
        status: 'pending',
        tableNumber: 3,
        type: 'assistance',
      },
    ]);
    await expect(service.findActive('other')).resolves.toEqual([]);
    expect(emit.mock.calls).toEqual([
      [
        SERVICE_CALL_CREATED_EVENT,
        expect.objectContaining({ organizationId: 'org', tableNumber: 3 }),
      ],
      [SERVICE_CALL_UPDATED_EVENT, { organizationId: 'org', tableNumber: 3 }],
    ]);
  });

  it('配置圖沒有的桌不顯示樓層', async () => {
    await call(1);

    await expect(service.findActive('org')).resolves.toMatchObject([
      { floor: null, tableNumber: 1 },
    ]);
  });

  it.each([
    ['沒有掃 QR code', undefined],
    ['別間門市的 QR code', scanned('other', 3)],
    ['門市沒有的桌號', scanned('org', 9)],
    [
      '櫃台的 QR code',
      issueOrderQrSession('org', 'secret-org', 'counter', null).value,
    ],
  ])('%s不能呼叫', async (_, session) => {
    const required = {
      response: { code: 'serviceCallTableRequired' },
      status: 404,
    };

    await expect(
      service.create('biru', session, 'assistance', OPEN_AT),
    ).rejects.toMatchObject(required);
    await expect(
      service.findForTable('biru', session, OPEN_AT),
    ).rejects.toMatchObject(required);
  });

  it('同一桌同一種需求同時送出也只有一筆，不同需求分開', async () => {
    await Promise.all([call(), call(), call()]);
    await service.create('biru', scanned('org', 3), 'cleaning', OPEN_AT);

    await expect(service.findActive('org')).resolves.toHaveLength(2);
    expect(
      emit.mock.calls.filter(([event]) => event === SERVICE_CALL_CREATED_EVENT),
    ).toHaveLength(2);
  });

  it('資料庫擋下同一桌同一種需求的第二筆', async () => {
    await call();

    await expect(
      client.exec(
        `insert into service_call (id, organization_id, dining_table_id, type) values ('dup', 'org', 'org-table-3', 'assistance')`,
      ),
    ).rejects.toThrow('serviceCall_diningTableId_type_active_uidx');
  });

  it('接手後客人看到狀態更新，其他店員不能重複接手', async () => {
    await call();
    const id = await activeId();

    await service.accept('org', id, 'amy');
    await service.accept('org', id, 'amy');

    await expect(service.accept('org', id, 'ben')).rejects.toMatchObject({
      response: { code: 'serviceCallAlreadyAccepted' },
      status: 409,
    });
    await expect(service.findActive('org')).resolves.toMatchObject([
      { acceptedByEmail: 'amy@example.com', acceptedByName: 'Amy' },
    ]);
    await expect(
      service.findForTable('biru', scanned('org', 3), OPEN_AT),
    ).resolves.toMatchObject({
      calls: [{ status: 'accepted', type: 'assistance' }],
    });
  });

  it('其他門市不能接手或完成', async () => {
    await call();
    const id = await activeId();
    const notFound = { response: { code: 'serviceCallNotFound' }, status: 404 };

    await expect(service.accept('other', id, 'amy')).rejects.toMatchObject(
      notFound,
    );
    await expect(service.complete('other', id, 'amy')).rejects.toMatchObject(
      notFound,
    );
  });

  it('完成後 1 分鐘內不能再呼叫同一種需求', async () => {
    await call();
    const id = await activeId();
    await service.accept('org', id, 'amy', after(1));
    await service.complete('org', id, 'ben', after(2));

    const { rows } = await client.query(
      'select status, accepted_by from service_call',
    );
    expect(rows).toEqual([{ accepted_by: 'amy', status: 'completed' }]);
    await expect(service.accept('org', id, 'ben')).rejects.toMatchObject({
      response: { code: 'serviceCallEnded' },
    });
    await expect(call(3, after(2.5))).rejects.toMatchObject({
      response: { code: 'serviceCallCooldown' },
      status: 409,
    });
    await expect(call(1, after(2.5))).resolves.toMatchObject({
      tableNumber: 1,
    });
    await expect(call(3, after(3.1))).resolves.toMatchObject({
      calls: [{ status: 'pending' }],
    });
  });

  it('非營業時間不接受呼叫', async () => {
    await expect(call(3, CLOSED_AT)).rejects.toMatchObject({
      response: { code: 'serviceCallStoreClosed' },
      status: 409,
    });
    await expect(
      service.findForTable('biru', scanned('org', 3), CLOSED_AT),
    ).resolves.toMatchObject({ isOpen: false });
  });

  it('打烊後結束該門市的呼叫，營業中的門市不受影響', async () => {
    await call();
    await service.create('other', scanned('other', 9), 'cleaning', OPEN_AT);

    await expect(service.expireStale(after(60))).resolves.toBe(0);
    await expect(service.expireStale(CLOSED_AT)).resolves.toBe(1);

    await expect(service.findActive('org')).resolves.toEqual([]);
    await expect(service.findActive('other')).resolves.toHaveLength(1);
    expect(emit).toHaveBeenLastCalledWith(SERVICE_CALL_UPDATED_EVENT, {
      organizationId: 'org',
      tableNumber: 3,
    });
  });

  it('接手 30 分鐘後沒按完成也會結束', async () => {
    await call();
    await service.accept('org', await activeId(), 'amy', OPEN_AT);

    await expect(service.expireStale(after(29))).resolves.toBe(0);
    await expect(service.expireStale(after(30))).resolves.toBe(1);
  });
});
