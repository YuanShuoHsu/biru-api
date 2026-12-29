import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { ReservationChange } from '../events/reservation-updated.event.js';

import { ReservationNotificationsService } from './reservation-notifications.service.js';

describe('ReservationNotificationsService（PGlite）', () => {
  let client: PGlite;
  let service: ReservationNotificationsService;

  const claimDueReminders = vi.fn();
  const findNoShowRecord = vi.fn();
  const findPenalty = vi.fn();
  const sendReservationNotification = vi.fn();
  const notify = (change: ReservationChange, reservationId: string) =>
    service.onUpdated({ change, organizationId: 'org', reservationId });

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new ReservationNotificationsService(
      db as unknown as DrizzleDB,
      { sendReservationNotification } as never,
      { claimDueReminders, findNoShowRecord, findPenalty } as never,
    );
    await client.exec(`
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into organization_special_hours (id, organization_id, valid_from, valid_through, note)
        values ('closed', 'org', '2027-01-15', '2027-01-15', '颱風停業');
      insert into "user" (id, name, first_name, email, lang) values ('amy', 'Amy', 'Amy', 'amy@example.com', 'ja');
      insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, status, cancel_reason, cancelled_at) values
        ('booked', 'org', 'amy', '2027-01-14', '2027-01-14T12:00+08:00', '2027-01-14T14:00+08:00', 6, 'booked', null, null),
        ('customer', 'org', 'amy', '2027-01-15', '2027-01-15T12:00+08:00', '2027-01-15T14:00+08:00', 2, 'cancelled', 'customer', now()),
        ('storeClosed', 'org', 'amy', '2027-01-15', '2027-01-16T01:00+08:00', '2027-01-16T03:00+08:00', 2, 'cancelled', 'storeClosed', now()),
        ('seated', 'org', 'amy', '2027-01-13', '2027-01-13T12:00+08:00', '2027-01-13T14:00+08:00', 2, 'seated', null, null);
      insert into reservation_table (id, reservation_id, organization_id, table_number, start_at, end_at, status) values
        ('t2', 'booked', 'org', 2, '2027-01-14T12:00+08:00', '2027-01-14T14:00+08:00', 'booked'),
        ('t1', 'booked', 'org', 1, '2027-01-14T12:00+08:00', '2027-01-14T14:00+08:00', 'booked');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    findPenalty.mockReset().mockResolvedValue(null);
    sendReservationNotification.mockReset().mockResolvedValue(undefined);
  });

  it('用會員的語言寄到會員信箱，附桌號與保留時間', async () => {
    await notify('booked', 'booked');

    expect(sendReservationNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        email: 'amy@example.com',
        heldUntil: new Date('2027-01-14T12:10:00+08:00'),
        kind: 'booked',
        lang: 'ja',
        path: '/reservations/biru/booked',
        storeNote: null,
        tableNumbers: [1, 2],
      }),
    );
  });

  it('臨時公休取消才附門市說明；記點一起寫進信裡', async () => {
    const penalty = { points: 0.5, score: 1, suspendedUntil: null };
    findPenalty.mockResolvedValue(penalty);

    await notify('cancelled', 'customer');
    await notify('cancelled', 'storeClosed');

    expect(sendReservationNotification.mock.calls).toEqual([
      [expect.objectContaining({ penalty, storeNote: null })],
      [expect.objectContaining({ storeNote: '颱風停業' })],
    ]);
  });

  it('更正誤記的未到時寄信，附更正後的累計與暫停期限', async () => {
    const suspendedUntil = new Date('2027-02-01T12:00:00+08:00');
    findNoShowRecord.mockResolvedValue({ score: 2, suspendedUntil });

    await notify('noShowCorrected', 'seated');
    await notify('noShowCorrected', 'booked');

    expect(sendReservationNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: 'noShowCorrected',
        penalty: { points: 0, score: 2, suspendedUntil },
      }),
    );
  });

  it('保留、入座不寄信；寄信前狀態已經變了也不寄', async () => {
    await notify('kept', 'booked');
    await notify('seated', 'seated');
    await notify('noShow', 'booked');
    await notify('booked', 'customer');

    expect(sendReservationNotification).not.toHaveBeenCalled();
  });

  it('一封提醒寄失敗不影響其他封', async () => {
    const logged = vi
      .spyOn(service['logger'], 'error')
      .mockImplementation(() => undefined);
    claimDueReminders.mockResolvedValue(['booked', 'booked']);
    sendReservationNotification.mockRejectedValueOnce(new Error('smtp down'));

    await expect(service.remindDue()).resolves.toBe(2);
    expect(sendReservationNotification).toHaveBeenCalledTimes(2);
    expect(sendReservationNotification).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'reminded' }),
    );
    logged.mockRestore();
  });
});
