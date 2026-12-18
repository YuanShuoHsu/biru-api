import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceAnnualLeaveNoticeCsvService } from './attendance-annual-leave-notice-csv.service.js';
import type { AttendanceLeavesService } from './attendance-leaves.service.js';

const translations = (lang: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${lang}/common.json`, import.meta.url),
      'utf8',
    ),
  ) as unknown;

const i18n = {
  t: (key: string, { lang }: { lang: string }) =>
    key
      .split('.')
      .slice(1)
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)[part],
        translations(lang),
      ),
} as unknown as I18nService<I18nTranslations>;

describe('AttendanceAnnualLeaveNoticeCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers and settlements, joins leave dates, sums payouts in dollars and writes times in Taiwan time', async () => {
    const attendanceLeavesService = {
      exportAnnualLeaveNotices: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          periodStart: new Date('2024-12-31T16:00:00Z'),
          periodEnd: new Date('2025-12-31T16:00:00Z'),
          notifiedAt: new Date('2025-01-01T01:00:00Z'),
          grantedMinutes: 3360,
          carriedInMinutes: 480,
          usedMinutes: 960,
          unusedMinutes: 2880,
          settlement: 'paid',
          leaves: [
            {
              startsAt: new Date('2025-03-03T01:00:00Z'),
              endsAt: new Date('2025-03-03T10:00:00Z'),
              leaveMinutes: 480,
            },
            {
              startsAt: new Date('2025-06-02T01:00:00Z'),
              endsAt: new Date('2025-06-02T10:00:00Z'),
              leaveMinutes: 480,
            },
          ],
          payouts: [
            {
              month: '2025-12',
              unusedMinutes: 1440,
              amountCents: '450050',
              paidOn: '2026-01-05',
            },
            {
              month: '2026-01',
              unusedMinutes: null,
              amountCents: '100000',
              paidOn: null,
            },
          ],
        },
        {
          employeeName: 'Ben, Jr.',
          employeeEmail: 'ben@example.com',
          periodStart: new Date('2025-12-31T16:00:00Z'),
          periodEnd: new Date('2026-12-31T16:00:00Z'),
          notifiedAt: null,
          grantedMinutes: 4800,
          carriedInMinutes: 0,
          usedMinutes: 0,
          unusedMinutes: 4800,
          settlement: 'ongoing',
          leaves: [],
          payouts: [],
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceAnnualLeaveNoticeCsvService(
      attendanceLeavesService as unknown as AttendanceLeavesService,
      i18n,
    );
    const query = { filterField: 'settlement', filterOperator: 'is' } as const;

    const csv = await service.annualLeaveNotices(actor, query);

    expect(
      attendanceLeavesService.exportAnnualLeaveNotices,
    ).toHaveBeenCalledWith(actor, query);
    expect(csv).toBe(
      '﻿員工,電子信箱,期間開始,期間結束,取得特休告知日,核給額度,上年度遞延,已用額度,特休日期,未休額度,單位,未休處理,特休未休工資\r\n' +
        'Amy,amy@example.com,2025-01-01 00:00:00,2026-01-01 00:00:00,2025-01-01 09:00:00,3360,480,960,2025-03-03 09:00:00–2025-03-03 18:00:00 / 2025-06-02 09:00:00–2025-06-02 18:00:00,2880,分鐘,已結清,5500.5\r\n' +
        '"Ben, Jr.",ben@example.com,2026-01-01 00:00:00,2027-01-01 00:00:00,,4800,0,0,,4800,分鐘,年度進行中,\r\n',
    );
  });
});
