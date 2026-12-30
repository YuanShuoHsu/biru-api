import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { ReservationsService } from './reservations.service.js';

const at = (time: string) => new Date(`${time}:00+08:00`);

describe('ReservationsService（PGlite）', () => {
  let client: PGlite;
  let service: ReservationsService;

  const emit = vi.fn();
  const findSession = vi.fn();
  const book = (
    time: string,
    {
      key = null,
      partySize = 2,
      slug = 'biru',
      userId = 'u1',
    }: {
      key?: string | null;
      partySize?: number;
      slug?: string;
      userId?: string;
    } = {},
  ) =>
    service.create(
      slug,
      userId,
      {
        name: '王小明',
        partySize,
        phoneNumber: '+886912345678',
        startAt: at(time).toISOString(),
      },
      key,
    );
  const rejection = (code: string, status = 409) => ({
    response: { code },
    status,
  });
  const tableRows = async () =>
    (
      await client.query(
        'select table_number, status from reservation_table order by table_number, start_at',
      )
    ).rows;
  const incident = (id: string, endedAt: string, status = 'noShow') =>
    client.query(
      `insert into reservation (id, organization_id, user_id, service_date, start_at, end_at, party_size, status, cancel_reason, cancelled_at, ended_at)
       values ($1, 'org', 'u1', '2026-12-01', $2::timestamptz, $2::timestamptz + interval '2 hours', 2, $3, $4, $5, $2)`,
      [
        id,
        endedAt,
        status,
        status === 'cancelled' ? 'customer' : null,
        status === 'cancelled' ? endedAt : null,
      ],
    );
  const available = async (partySize: number, date = '2026-12-21') =>
    (await service.findAvailability('biru', { date, partySize })).slots
      .filter((slot) => slot.available)
      .map(({ startAt }) =>
        startAt.toLocaleTimeString('en-GB', {
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Asia/Taipei',
        }),
      );

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new ReservationsService(
      db as unknown as DrizzleDB,
      { emit } as never,
      { findSession } as never,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({ now: at('2026-12-20T08:00'), toFake: ['Date'] });
    emit.mockClear();
    findSession.mockResolvedValue({ mode: 'dineIn', tableNumber: 1 });
    await client.exec(`
      truncate organization, "user", deleted_record cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, opening_hours) values
        ('org', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 09:00-18:00'),
        ('other', 'Other', 'other', now(), 'TW', '桃園市', '大園區', '中正東路一段', 'Mo-Su 18:00-02:00');
      insert into "user" (id, name, first_name, email) values
        ('u1', '王小明', '小明', 'u1@example.com'),
        ('u2', '陳小華', '小華', 'u2@example.com'),
        ('u3', '林小美', '小美', 'u3@example.com');
      insert into dining_table (id, organization_id, table_number, min_party_size, max_party_size) values
        ('t1', 'org', 1, 1, 4), ('t2', 'org', 2, 1, 4), ('t3', 'org', 3, 1, 4), ('t4', 'org', 4, 1, 4),
        ('o1', 'other', 1, 1, 4), ('o2', 'other', 2, 1, 4);
      insert into dining_table_combination (id, organization_id, table_numbers) values ('c1', 'org', '{1,2}');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('可訂日期與時段', () => {
    it('列出 30 天內有營業的日期，最多人數含併桌但不超過一半座位', async () => {
      await client.exec(`
        insert into organization_special_hours (id, organization_id, valid_from, valid_through)
        values ('closed', 'org', '2026-12-25', '2026-12-25');
      `);

      const { dates, maxPartySize } = await service.findDates('biru');

      expect(maxPartySize).toBe(8);
      expect(dates).toHaveLength(30);
      expect(dates.at(0)).toBe('2026-12-20');
      expect(dates.at(-1)).toBe('2027-01-19');
      expect(dates).not.toContain('2026-12-25');
    });

    it('沒有桌位或已歇業的門市不開放訂位', async () => {
      await client.exec(`
        delete from dining_table where organization_id = 'org';
        update organization set closed_at = now() where id = 'other';
      `);

      for (const slug of ['biru', 'other'])
        await expect(service.findDates(slug)).resolves.toEqual({
          dates: [],
          maxPartySize: 0,
        });
      await expect(
        service.findAvailability('other', { date: '2026-12-21', partySize: 2 }),
      ).resolves.toEqual({ slots: [] });
      await expect(
        book('2026-12-21T19:00', { slug: 'other' }),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('線上訂走一半座位後，重疊的時段都滿了，前後時段照常', async () => {
      const { id } = await book('2026-12-21T12:00', { partySize: 8 });

      const slots = await available(2);

      expect(slots.slice(0, 3)).toEqual(['09:00', '09:30', '10:00']);
      expect(slots.at(3)).toBe('14:00');
      const { slots: own } = await service.findAvailability('biru', {
        date: '2026-12-21',
        partySize: 2,
        reservationId: id,
      });
      expect(own.every((slot) => slot.available)).toBe(true);
    });

    it('當天只列出 2 小時後的時段', async () => {
      vi.setSystemTime(at('2026-12-20T13:10'));

      await expect(available(2, '2026-12-20')).resolves.toEqual([
        '15:30',
        '16:00',
      ]);
    });
  });

  describe('訂位', () => {
    it('排好桌、記下占用時段並通知', async () => {
      const created = await book('2026-12-21T12:00');

      expect(created).toMatchObject({
        canCancel: true,
        canModify: true,
        cancelPenalty: 0,
        endAt: at('2026-12-21T14:00'),
        heldUntil: at('2026-12-21T12:10'),
        organization: { name: 'Biru', slug: 'biru' },
        serviceDate: '2026-12-21',
        status: 'booked',
        tableNumbers: [1],
      });
      await expect(tableRows()).resolves.toEqual([
        { status: 'booked', table_number: 1 },
      ]);
      expect(emit).toHaveBeenCalledExactlyOnceWith('reservation.updated', {
        change: 'booked',
        organizationId: 'org',
        reservationId: created.id,
      });
    });

    it('坐不下單桌的人數自動併桌', async () => {
      await expect(
        book('2026-12-21T12:00', { partySize: 6 }),
      ).resolves.toMatchObject({ tableNumbers: [1, 2] });
    });

    it('凌晨的時段算前一天的營業日', async () => {
      await expect(
        book('2026-12-22T00:00', { slug: 'other' }),
      ).resolves.toMatchObject({ serviceDate: '2026-12-21' });
    });

    it('同一把鍵重送時回傳同一筆，只通知一次；別人用同一把鍵不受影響', async () => {
      const first = await book('2026-12-21T12:00', { key: 'k' });
      const again = await book('2026-12-21T12:00', { key: 'k' });
      const other = await book('2026-12-21T12:00', { key: 'k', userId: 'u2' });

      expect(again.id).toBe(first.id);
      expect(other.id).not.toBe(first.id);
      expect(emit).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['不在整點或半點', '2026-12-21T12:10'],
      ['打烊前坐不滿 2 小時', '2026-12-21T16:30'],
      ['不到 2 小時後', '2026-12-20T09:30'],
      ['超過 30 天', '2027-01-20T12:00'],
    ])('%s的時段不能訂', async (_, time) => {
      await expect(book(time)).rejects.toMatchObject(
        rejection('reservationSlotUnavailable', 400),
      );
    });

    it('一半座位訂滿後拒絕，不留下任何資料', async () => {
      await book('2026-12-21T12:00');
      await book('2026-12-21T13:00', { userId: 'u2' });

      await expect(
        book('2026-12-21T13:30', { userId: 'u3' }),
      ).rejects.toMatchObject(rejection('reservationSlotFull'));
      await expect(tableRows()).resolves.toHaveLength(2);
    });

    it('同一間門市一天一筆，全品牌最多兩筆', async () => {
      await book('2026-12-21T09:00');
      await expect(book('2026-12-21T15:00')).rejects.toMatchObject(
        rejection('reservationSameDayExists'),
      );

      await book('2026-12-21T19:00', { slug: 'other' });
      await expect(book('2026-12-22T12:00')).rejects.toMatchObject(
        rejection('reservationLimitReached'),
      );
    });

    it('12 個月內累計 2 次未到時暫停 1 個月，並說明恢復時間', async () => {
      await incident('i1', '2026-12-01T12:00:00+08:00');
      await incident('i2', '2026-12-05T12:00:00+08:00', 'cancelled');
      await expect(book('2026-12-21T12:00')).resolves.toBeDefined();

      await incident('i3', '2026-12-10T12:00:00+08:00', 'cancelled');
      const suspendedUntil = at('2027-01-10T12:00');

      await expect(book('2026-12-22T12:00')).rejects.toMatchObject({
        response: { code: 'reservationSuspended', suspendedUntil },
        status: 403,
      });
      await expect(service.findMine('u1')).resolves.toMatchObject({
        suspendedUntil,
        upcoming: [{ serviceDate: '2026-12-21' }],
      });
      await expect(service.findMine('u2')).resolves.toEqual({
        suspendedUntil: null,
        upcoming: [],
      });
    });
  });

  describe('查詢與修改', () => {
    it('已提早離席的不再列為還沒結束的訂位', async () => {
      const { id } = await book('2026-12-21T12:00');
      await client.query(
        "update reservation set status = 'seated', ended_at = now() where id = $1",
        [id],
      );

      await expect(service.findMine('u1')).resolves.toMatchObject({
        upcoming: [],
      });
    });

    it('別人的訂位、別間門市的網址都找不到', async () => {
      const { id } = await book('2026-12-21T12:00');

      for (const attempt of [
        () => service.findOwn('biru', 'u2', id),
        () => service.findOwn('other', 'u1', id),
        () => service.update('biru', 'u2', id, { partySize: 3 }),
        () => service.cancel('biru', 'u2', id),
        () => service.keep('other', 'u1', id),
      ])
        await expect(attempt()).rejects.toMatchObject(
          rejection('reservationNotFound', 404),
        );
    });

    it('換時間與人數時重新排桌，自己原本的桌不算占用，保留回覆歸零', async () => {
      const { id } = await book('2026-12-21T12:00', { partySize: 8 });
      await service.keep('biru', 'u1', id);
      emit.mockClear();

      await expect(
        service.update('biru', 'u1', id, {
          partySize: 7,
          startAt: at('2026-12-21T13:00').toISOString(),
        }),
      ).resolves.toMatchObject({
        endAt: at('2026-12-21T15:00'),
        keptAt: null,
        partySize: 7,
        tableNumbers: [1, 2],
      });
      await expect(tableRows()).resolves.toHaveLength(2);
      expect(emit).toHaveBeenCalledExactlyOnceWith(
        'reservation.updated',
        expect.objectContaining({ change: 'rescheduled' }),
      );
    });

    it('排不到桌時保留原訂位', async () => {
      const { id } = await book('2026-12-21T12:00');
      await book('2026-12-21T12:00', { userId: 'u2' });

      await expect(
        service.update('biru', 'u1', id, { partySize: 8 }),
      ).rejects.toMatchObject(rejection('reservationSlotFull'));
      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        partySize: 2,
        tableNumbers: [1],
      });
    });

    it('只改聯絡資料與備註時不換桌、不通知', async () => {
      const { id } = await book('2026-12-21T12:00');
      emit.mockClear();

      await expect(
        service.update('biru', 'u1', id, { name: '王大明', note: '靠窗' }),
      ).resolves.toMatchObject({ name: '王大明', note: '靠窗' });
      await expect(
        service.update('biru', 'u1', id, { note: '' }),
      ).resolves.toMatchObject({ name: '王大明', note: null });
      expect(emit).not.toHaveBeenCalled();
    });

    it('開始前 2 小時內不能修改', async () => {
      const { id } = await book('2026-12-20T12:00');
      vi.setSystemTime(at('2026-12-20T10:01'));

      await expect(
        service.update('biru', 'u1', id, {
          startAt: at('2026-12-21T12:00').toISOString(),
        }),
      ).rejects.toMatchObject(rejection('reservationNotModifiable'));
    });
  });

  describe('保留與取消', () => {
    it('取消後釋出桌位，不能再操作', async () => {
      const { id } = await book('2026-12-21T12:00');

      await expect(service.cancel('biru', 'u1', id)).resolves.toMatchObject({
        canCancel: false,
        cancelPenalty: 0,
        cancelReason: 'customer',
        status: 'cancelled',
      });
      await expect(tableRows()).resolves.toEqual([
        { status: 'cancelled', table_number: 1 },
      ]);
      for (const attempt of [
        () => service.cancel('biru', 'u1', id),
        () => service.keep('biru', 'u1', id),
      ])
        await expect(attempt()).rejects.toMatchObject(
          rejection('reservationTransitionInvalid'),
        );
      await expect(book('2026-12-21T12:00')).resolves.toMatchObject({
        tableNumbers: [1],
      });
    });

    it('開始前 60 分鐘內先告知取消記 0.5 次', async () => {
      const { id } = await book('2026-12-20T12:00');
      vi.setSystemTime(at('2026-12-20T10:59'));
      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        cancelPenalty: 0,
      });
      vi.setSystemTime(at('2026-12-20T11:00'));

      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        canCancel: true,
        cancelPenalty: 0.5,
      });
    });

    it('門市設了臨時公休但還沒處理時，客人自己取消不記點', async () => {
      const { id } = await book('2026-12-20T12:00');
      await client.exec(`
        insert into organization_special_hours (id, organization_id, valid_from, valid_through)
        values ('closed', 'org', '2026-12-20', '2026-12-20');
      `);
      vi.setSystemTime(at('2026-12-20T11:30'));
      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        cancelPenalty: 0,
        organization: { name: 'Biru', slug: 'biru' },
      });
      await expect(service.findMine('u1')).resolves.toMatchObject({
        upcoming: [{ cancelPenalty: 0, id }],
      });

      await expect(service.cancel('biru', 'u1', id)).resolves.toMatchObject({
        cancelReason: 'storeClosed',
        status: 'cancelled',
      });
      await expect(service.findPenalty('u1', id)).resolves.toBeNull();
    });

    it('每週營業時間改成當天公休但還沒處理時，客人自己取消不記點', async () => {
      const { id } = await book('2026-12-20T12:00');
      vi.setSystemTime(at('2026-12-20T11:30'));
      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        cancelPenalty: 0.5,
      });
      await client.exec(
        `update organization set opening_hours = 'Mo-Sa 09:00-18:00' where id = 'org'`,
      );
      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        cancelPenalty: 0,
      });

      await expect(service.cancel('biru', 'u1', id)).resolves.toMatchObject({
        cancelReason: 'storeClosed',
        status: 'cancelled',
      });
      await expect(service.findPenalty('u1', id)).resolves.toBeNull();
    });

    it('過了保留時間不能自己取消，由店員標記未到', async () => {
      const { id } = await book('2026-12-20T12:00');
      vi.setSystemTime(at('2026-12-20T12:09'));
      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        canCancel: true,
      });
      vi.setSystemTime(at('2026-12-20T12:10'));

      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        canCancel: false,
        status: 'booked',
      });
      await expect(service.cancel('biru', 'u1', id)).rejects.toMatchObject(
        rejection('reservationTransitionInvalid'),
      );
    });
  });

  describe('掃桌上的 QR code', () => {
    it('開始前 15 分鐘起可報到，併桌掃任一桌都行，姓名遮罩', async () => {
      const { id } = await book('2026-12-20T12:00', { partySize: 6 });
      findSession.mockResolvedValue({ mode: 'dineIn', tableNumber: 2 });
      vi.setSystemTime(at('2026-12-20T11:44'));
      await expect(service.findTableStatus('biru', 'qr')).resolves.toEqual({
        checkIn: null,
        nextStartAt: at('2026-12-20T12:00'),
      });
      await expect(service.checkIn('biru', 'qr')).rejects.toMatchObject(
        rejection('reservationCheckInUnavailable'),
      );

      vi.setSystemTime(at('2026-12-20T11:45'));
      await expect(service.findTableStatus('biru', 'qr')).resolves.toEqual({
        checkIn: {
          maskedName: '王＊＊',
          partySize: 6,
          startAt: at('2026-12-20T12:00'),
        },
        nextStartAt: null,
      });
      await service.checkIn('biru', 'qr');

      await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
        canCancel: false,
        seatedAt: at('2026-12-20T11:45'),
        status: 'seated',
      });
      await expect(service.checkIn('biru', 'qr')).rejects.toMatchObject(
        rejection('reservationCheckInUnavailable'),
      );
    });

    it('前一組逾時未標記時，下一組到了報到時間以下一組為準', async () => {
      await book('2026-12-20T12:00');
      await book('2026-12-20T14:00', { partySize: 4, userId: 'u2' });
      vi.setSystemTime(at('2026-12-20T13:00'));
      await expect(
        service.findTableStatus('biru', 'qr'),
      ).resolves.toMatchObject({
        checkIn: { partySize: 2 },
        nextStartAt: at('2026-12-20T14:00'),
      });

      vi.setSystemTime(at('2026-12-20T13:45'));
      await expect(
        service.findTableStatus('biru', 'qr'),
      ).resolves.toMatchObject({ checkIn: { partySize: 4 } });
    });

    it('外帶 QR code 與隔天的訂位都不顯示', async () => {
      await book('2026-12-21T09:00');
      vi.setSystemTime(at('2026-12-20T17:00'));
      await expect(service.findTableStatus('biru', 'qr')).resolves.toEqual({
        checkIn: null,
        nextStartAt: null,
      });

      findSession.mockResolvedValue({ mode: 'pickup' });
      vi.setSystemTime(at('2026-12-21T09:00'));
      await expect(service.findTableStatus('biru', 'qr')).resolves.toEqual({
        checkIn: null,
        nextStartAt: null,
      });
    });
  });

  describe('提醒', () => {
    it('到了開始前 2 小時標記一次；才剛成立的不再提醒', async () => {
      const { id } = await book('2026-12-20T12:00');
      vi.setSystemTime(at('2026-12-20T09:59'));
      await expect(service.claimDueReminders()).resolves.toEqual([]);

      vi.setSystemTime(at('2026-12-20T10:00'));
      await book('2026-12-20T12:30', { userId: 'u2' });
      await expect(service.claimDueReminders()).resolves.toEqual([id]);

      vi.setSystemTime(at('2026-12-20T10:31'));
      await expect(service.claimDueReminders()).resolves.toEqual([]);
    });

    it('已取消或當天臨時公休的不提醒', async () => {
      const { id } = await book('2026-12-20T12:00');
      await service.cancel('biru', 'u1', id);
      await book('2026-12-20T12:00', { userId: 'u2' });
      await client.exec(`
        insert into organization_special_hours (id, organization_id, valid_from, valid_through)
        values ('closed', 'org', '2026-12-20', '2026-12-20');
      `);
      vi.setSystemTime(at('2026-12-20T10:30'));

      await expect(service.claimDueReminders()).resolves.toEqual([]);
    });

    it('每週營業時間改成當天公休的不提醒', async () => {
      const { id } = await book('2026-12-20T12:00');
      vi.setSystemTime(at('2026-12-20T10:30'));
      await client.exec(
        `update organization set opening_hours = 'Mo-Sa 09:00-18:00' where id = 'org'`,
      );
      await expect(service.claimDueReminders()).resolves.toEqual([]);

      await client.exec(
        `update organization set opening_hours = 'Mo-Su 09:00-18:00' where id = 'org'`,
      );
      await expect(service.claimDueReminders()).resolves.toEqual([id]);
    });

    it('改到別的時間後重新提醒', async () => {
      const { id } = await book('2026-12-20T12:00');
      await service.update('biru', 'u1', id, {
        startAt: at('2026-12-21T12:00').toISOString(),
      });
      vi.setSystemTime(at('2026-12-21T10:00'));

      await expect(service.claimDueReminders()).resolves.toEqual([id]);
    });
  });

  describe('未到記點', () => {
    it('回傳這筆記幾次、累計幾次與暫停到何時；沒有記點的為 null', async () => {
      await incident('i1', '2026-12-01T12:00:00+08:00');
      const { id } = await book('2026-12-20T12:00');
      await expect(service.findPenalty('u1', id)).resolves.toBeNull();

      vi.setSystemTime(at('2026-12-20T11:30'));
      await service.cancel('biru', 'u1', id);
      await expect(service.findPenalty('u1', id)).resolves.toEqual({
        points: 0.5,
        score: 1.5,
        suspendedUntil: null,
      });

      await incident('i2', '2026-12-20T11:30:00+08:00');
      await expect(service.findPenalty('u1', 'i2')).resolves.toEqual({
        points: 1,
        score: 2.5,
        suspendedUntil: at('2027-01-20T11:30'),
      });

      await client.query(
        `update reservation set status = 'seated', ended_at = null where id = 'i2'`,
      );
      await expect(service.findNoShowRecord('u1')).resolves.toEqual({
        score: 1.5,
        suspendedUntil: null,
      });
    });
  });

  describe('已印出的預約小單', () => {
    const bookPrinted = async () => {
      const { id } = await book('2026-12-20T12:00');
      await client.query(
        `insert into reservation_print_job (id, organization_id, reservation_id, status) values ('job', 'org', $1, 'printed')`,
        [id],
      );

      return id;
    };
    const voided = () =>
      emit.mock.calls
        .filter(([event]) => event === 'reservation.slipVoided')
        .map(([, payload]) => payload);

    it.each([
      ['改人數', { partySize: 3 }],
      ['改成遮罩後不同的姓名', { name: '陳小明' }],
    ])('%s時請店員收掉', async (_, changes) => {
      const id = await bookPrinted();

      await service.update('biru', 'u1', id, changes);

      expect(voided()).toEqual([
        {
          organizationId: 'org',
          reservationId: id,
          startAt: at('2026-12-20T12:00'),
          tableNumbers: [1],
        },
      ]);
    });

    it('取消時請店員收掉；小單上的內容沒變時不用', async () => {
      const id = await bookPrinted();

      await service.update('biru', 'u1', id, { name: '王大明', note: '靠窗' });
      expect(voided()).toEqual([]);

      await service.cancel('biru', 'u1', id);
      expect(voided()).toHaveLength(1);
    });
  });

  it('結束滿 30 天後清除姓名、電話、備註與異動紀錄中的同欄位', async () => {
    const { id } = await book('2026-12-20T12:00');
    await book('2026-12-20T15:00', { userId: 'u2' });
    await client.query(
      `insert into audit_log (id, actor_name, actor_email, organization_id, resource, resource_id, action, changes, created_at)
       values ('a1', 'Owner', 'owner@example.com', 'org', 'reservation', $1, 'update', '{"note":{"before":null,"after":"x"},"status":{"before":"booked","after":"seated"}}', now())`,
      [id],
    );
    vi.setSystemTime(at('2027-01-19T14:30'));

    await expect(service.erasePersonalData()).resolves.toBe(1);
    await expect(service.erasePersonalData()).resolves.toBe(0);
    await expect(service.findOwn('biru', 'u1', id)).resolves.toMatchObject({
      name: null,
      partySize: 2,
      phoneNumber: null,
    });
    expect((await client.query('select changes from audit_log')).rows).toEqual([
      { changes: { status: { after: 'seated', before: 'booked' } } },
    ]);
  });
});
