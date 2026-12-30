import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { I18nService } from 'nestjs-i18n';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { MailsService } from '../mails/mails.service.js';
import type { NotificationsService } from '../push/notifications.service.js';

import { AttendanceNotificationsService } from './attendance-notifications.service.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';

const ORG = 'org';
const DAY = 24 * 60 * 60 * 1000;

describe('AttendanceNotificationsService 停權帳號的出勤通知', () => {
  let client: PGlite;
  let service: AttendanceNotificationsService;
  const sendAttendanceNotification = vi.fn();
  const sendAnnualLeaveEntitlement = vi.fn();
  const sendShiftsPublished = vi.fn();
  const pushToAdminUsers = vi.fn<NotificationsService['pushToAdminUsers']>();
  const now = new Date();

  beforeAll(async () => {
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new AttendanceNotificationsService(
      db as unknown as DrizzleDB,
      {
        sendAttendanceNotification,
        sendAnnualLeaveEntitlement,
        sendShiftsPublished,
      } as unknown as MailsService,
      new AttendanceShiftsService(
        db as unknown as DrizzleDB,
        new EventEmitter2(),
      ),
      { pushToAdminUsers } as unknown as NotificationsService,
      { t: (key: string) => key } as unknown as I18nService<I18nTranslations>,
    );
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    sendAttendanceNotification.mockReset();
    sendAnnualLeaveEntitlement.mockReset();
    sendShiftsPublished.mockReset();
    pushToAdminUsers.mockReset().mockResolvedValue(false);
    await client.exec(
      'truncate attendance_annual_leave_notice, attendance_employee, member, organization, "user" cascade',
    );
    await client.exec(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ('${ORG}', '碧露', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段');
       insert into "user" (id, name, first_name, email, lang, banned, ban_expires) values
         ('owner', 'Owner', 'Owner', 'owner@example.com', 'zh-TW', false, null),
         ('banned', 'Banned', 'Banned', 'banned@example.com', 'zh-TW', true, null),
         ('lapsed', 'Lapsed', 'Lapsed', 'lapsed@example.com', 'zh-TW', true, now() - interval '1 day'),
         ('amy', 'Amy', 'Amy', 'amy@example.com', 'zh-TW', false, null);
       insert into member (id, organization_id, user_id, role, created_at) values
         ('m-owner', '${ORG}', 'owner', 'owner', now()),
         ('m-banned', '${ORG}', 'banned', 'owner', now()),
         ('m-lapsed', '${ORG}', 'lapsed', 'owner', now()),
         ('m-amy', '${ORG}', 'amy', 'member', now());
       insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-amy', '${ORG}', 'amy', now() - interval '1 year'),
         ('emp-banned', '${ORG}', 'banned', now() - interval '1 year');`,
    );
  });

  const subject = (employeeId: string) => ({
    organizationId: ORG,
    employeeId,
    kind: 'leave' as const,
    startsAt: new Date(now.getTime() + DAY),
    endsAt: new Date(now.getTime() + 2 * DAY),
  });

  const recipientsOf = (mock: ReturnType<typeof vi.fn>) =>
    (mock.mock.calls as [{ recipient: { email: string } }][])
      .map(([{ recipient }]) => recipient.email)
      .sort();

  it('送審通知只寄給沒有停權（或停權已到期）的審核者', async () => {
    await service.onSubmitted(subject('emp-amy'));

    expect(recipientsOf(sendAttendanceNotification)).toEqual([
      'lapsed@example.com',
      'owner@example.com',
    ]);
  });

  it('審核結果不寄給停權中的員工', async () => {
    await service.onReviewed({
      ...subject('emp-banned'),
      reviewerUserId: 'owner',
      status: 'approved',
      reason: '',
    });

    expect(sendAttendanceNotification).not.toHaveBeenCalled();
  });

  it('審核結果照常寄給沒有停權的員工', async () => {
    await service.onReviewed({
      ...subject('emp-amy'),
      reviewerUserId: 'owner',
      status: 'approved',
      reason: '',
    });

    expect(recipientsOf(sendAttendanceNotification)).toEqual([
      'amy@example.com',
    ]);
  });

  it('送審通知推播到的審核者不再寄信，沒推播到的照常寄', async () => {
    pushToAdminUsers.mockImplementation(([userId]) =>
      Promise.resolve(userId === 'owner'),
    );

    await service.onSubmitted(subject('emp-amy'));

    expect(recipientsOf(sendAttendanceNotification)).toEqual([
      'lapsed@example.com',
    ]);
    expect(pushToAdminUsers).toHaveBeenCalledTimes(2);
    expect(pushToAdminUsers).toHaveBeenCalledWith(['owner'], expect.anything());
    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['lapsed'],
      expect.anything(),
    );
  });

  it('審核結果推播到員工就不寄信', async () => {
    pushToAdminUsers.mockResolvedValue(true);

    await service.onReviewed({
      ...subject('emp-amy'),
      reviewerUserId: 'owner',
      status: 'rejected',
      reason: '',
    });

    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['amy'],
      expect.objectContaining({
        title: 'push.attendance_reviewed.title',
        args: { organizationName: '碧露', reviewerName: 'Owner' },
      }),
    );
    const [[, message]] = pushToAdminUsers.mock.calls;
    expect(message.localizedArgs?.('en')).toMatchObject({
      requestName: 'mail.attendance_notification.kinds.leave',
      result: 'mail.attendance_notification.results.rejected',
    });
    expect(sendAttendanceNotification).not.toHaveBeenCalled();
  });

  it('審核結果推播不到員工時改寄信', async () => {
    await service.onReviewed({
      ...subject('emp-amy'),
      reviewerUserId: 'owner',
      status: 'approved',
      reason: '',
    });

    expect(pushToAdminUsers).toHaveBeenCalledWith(['amy'], expect.anything());
    expect(recipientsOf(sendAttendanceNotification)).toEqual([
      'amy@example.com',
    ]);
  });

  const revocation = (requesterUserId = 'owner') => ({
    organizationId: ORG,
    employeeId: 'emp-amy',
    startsAt: new Date(now.getTime() + DAY),
    endsAt: new Date(now.getTime() + 2 * DAY),
    requesterUserId,
  });

  it('主管提出撤銷加班時通知員工，附上原因', async () => {
    await service.onRevocationRequested({
      ...revocation(),
      reason: '客人取消包場',
    });

    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['amy'],
      expect.objectContaining({
        title: 'push.overtime_revocation_requested.title',
        path: '/attendance/mine/requests?organization=biru',
      }),
    );
    expect(sendAttendanceNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        direction: 'revocation_requested',
        reason: '客人取消包場',
        recipient: expect.objectContaining({ email: 'amy@example.com' }),
        reviewerName: 'Owner',
      }),
    );
  });

  it('員工回覆後通知提出的主管，停權中的不寄', async () => {
    await service.onRevocationReviewed({
      ...revocation('banned'),
      status: 'rejected',
    });
    expect(sendAttendanceNotification).not.toHaveBeenCalled();

    await service.onRevocationReviewed({ ...revocation(), status: 'rejected' });
    expect(sendAttendanceNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        direction: 'revocation_rejected',
        path: '/attendance/schedule/reviews?organization=biru',
        recipient: expect.objectContaining({ email: 'owner@example.com' }),
      }),
    );
  });

  it('發布班表時每位員工只收到一則，略過發布者本人與停權中的員工', async () => {
    await client.exec(
      `insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-owner', '${ORG}', 'owner', now() - interval '1 year')`,
    );

    await service.onShiftsPublished({
      organizationId: ORG,
      publisherUserId: 'owner',
      shifts: [
        ['emp-amy', '2026-03-12T09:00:00+08:00'],
        ['emp-amy', '2026-03-10T09:00:00+08:00'],
        ['emp-owner', '2026-03-10T09:00:00+08:00'],
        ['emp-banned', '2026-03-10T09:00:00+08:00'],
      ].map(([employeeId, startsAt]) => ({
        employeeId,
        startsAt: new Date(startsAt),
      })),
    });

    expect(sendShiftsPublished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        recipient: expect.objectContaining({ email: 'amy@example.com' }),
        organizationName: '碧露',
        path: '/attendance/mine/shifts?organization=biru',
        period: expect.stringMatching(/3\D+10\D.*12/),
        shiftCount: '2',
      }),
    );
  });

  it('發布班表推播到員工就不寄信', async () => {
    pushToAdminUsers.mockResolvedValue(true);

    await service.onShiftsPublished({
      organizationId: ORG,
      publisherUserId: 'owner',
      shifts: [
        {
          employeeId: 'emp-amy',
          startsAt: new Date('2026-03-10T09:00:00+08:00'),
        },
      ],
    });

    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['amy'],
      expect.objectContaining({
        title: 'push.attendance_shifts_published.title',
        args: { organizationName: '碧露', shiftCount: '1' },
      }),
    );
    expect(sendShiftsPublished).not.toHaveBeenCalled();
  });

  it('提醒填可上班時段，停權的員工不通知', async () => {
    await service.onAvailabilityRequested({
      organizationId: ORG,
      employeeIds: ['emp-amy', 'emp-banned'],
    });

    expect(sendShiftsPublished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        announcement: 'availability_requested',
        path: '/attendance/mine/shifts?organization=biru',
        recipient: expect.objectContaining({ email: 'amy@example.com' }),
      }),
    );
  });

  it('取消班次時通知員工，操作者本人與停權的員工不通知', async () => {
    const startsAt = new Date('2026-03-10T09:00:00+08:00');
    const endsAt = new Date('2026-03-10T13:00:00+08:00');
    await client.exec(
      `insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-owner', '${ORG}', 'owner', now() - interval '1 year')`,
    );

    await service.onShiftsCancelled({
      organizationId: ORG,
      cancelledByUserId: 'owner',
      shifts: ['emp-amy', 'emp-owner', 'emp-banned'].map((employeeId) => ({
        employeeId,
        startsAt,
        endsAt,
      })),
    });

    expect(sendShiftsPublished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        announcement: 'shifts_cancelled',
        path: '/attendance/mine/shifts?organization=biru',
        period: expect.stringMatching(/10\D.*09:00.*13:00/),
        recipient: expect.objectContaining({ email: 'amy@example.com' }),
        shiftCount: '1',
      }),
    );
  });

  it('改時間時附上原本與新的時段', async () => {
    await service.onShiftRescheduled({
      organizationId: ORG,
      rescheduledByUserId: 'owner',
      employeeId: 'emp-amy',
      startsAt: new Date('2026-03-10T10:00:00+08:00'),
      endsAt: new Date('2026-03-10T14:00:00+08:00'),
      previous: {
        startsAt: new Date('2026-03-10T09:00:00+08:00'),
        endsAt: new Date('2026-03-10T13:00:00+08:00'),
      },
    });

    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['amy'],
      expect.objectContaining({ title: 'push.shift_rescheduled.title' }),
    );
    expect(sendShiftsPublished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        announcement: 'shift_rescheduled',
        period: expect.stringMatching(/10:00.*14:00/),
        previousPeriod: expect.stringMatching(/09:00.*13:00/),
      }),
    );
  });

  it('讓班核准時說明這個班仍由本人負責，不只寫已核准', async () => {
    await service.onReviewed({
      ...subject('emp-amy'),
      kind: 'release',
      reviewerUserId: 'owner',
      status: 'approved',
      reason: '',
    });

    expect(pushToAdminUsers).toHaveBeenCalledWith(
      ['amy'],
      expect.objectContaining({ body: 'push.shift_release_approved.body' }),
    );
    expect(sendAttendanceNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ direction: 'release_approved' }),
    );
  });

  it('有人提出換班時通知對方，附上兩邊的時段與原因', async () => {
    await client.exec(
      `insert into attendance_employee (id, organization_id, user_id, hired_at) values
         ('emp-owner', '${ORG}', 'owner', now() - interval '1 year')`,
    );
    const { startsAt, endsAt } = subject('emp-amy');
    const offered = {
      startsAt: new Date(now.getTime() + 3 * DAY),
      endsAt: new Date(now.getTime() + 4 * DAY),
    };

    await service.onSwapRequested({
      organizationId: ORG,
      employeeId: 'emp-amy',
      requesterEmployeeId: 'emp-owner',
      startsAt,
      endsAt,
      offered,
      reason: '看診',
    });

    expect(sendAttendanceNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        direction: 'swap_requested',
        employeeName: 'Owner',
        offered,
        reason: '看診',
        recipient: expect.objectContaining({ email: 'amy@example.com' }),
        startsAt,
      }),
    );
  });

  it('讓出的班有人接手時通知原本的員工', async () => {
    const { startsAt, endsAt } = subject('emp-amy');
    await service.onReleaseFilled({
      organizationId: ORG,
      employeeId: 'emp-amy',
      claimantEmployeeId: 'emp-banned',
      startsAt,
      endsAt,
    });

    expect(sendAttendanceNotification).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        direction: 'release_filled',
        employeeName: 'Banned',
        recipient: expect.objectContaining({ email: 'amy@example.com' }),
      }),
    );
  });

  it('有空班時只通知該團隊的在職員工，略過讓出的人', async () => {
    await client.exec(
      `insert into attendance_employee (id, organization_id, user_id, hired_at, terminated_at) values
         ('emp-lapsed', '${ORG}', 'lapsed', now() - interval '1 year', null),
         ('emp-owner', '${ORG}', 'owner', now() - interval '1 year', now() - interval '1 day');
       insert into team (id, name, organization_id, created_at) values ('bar', '吧台', '${ORG}', now());
       insert into team_member (id, team_id, user_id, created_at) values
         ('t-lapsed', 'bar', 'lapsed', now()), ('t-owner', 'bar', 'owner', now())`,
    );
    const startsAt = new Date(now.getTime() + DAY);

    await service.onOpenShiftsAdded({
      organizationId: ORG,
      addedByUserId: 'boss',
      shifts: [
        { teamId: 'bar', startsAt },
        { teamId: null, releasedByEmployeeId: 'emp-amy', startsAt },
      ],
    });

    expect(sendShiftsPublished).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        announcement: 'open_shifts_available',
        path: '/attendance/mine/open-shifts?organization=biru',
        recipient: expect.objectContaining({ email: 'lapsed@example.com' }),
        shiftCount: '2',
      }),
    );
  });

  it('特休通知是法定告知，停權中的員工照樣寄', async () => {
    await client.query('update attendance_employee set hired_at = $1', [
      new Date(now.getTime() - 200 * DAY),
    ]);

    await service.notifyAnnualLeaveEntitlements(now);

    expect(recipientsOf(sendAnnualLeaveEntitlement)).toEqual([
      'amy@example.com',
      'banned@example.com',
    ]);
  });
});
