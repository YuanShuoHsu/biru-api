import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceShiftCsvService } from './attendance-shift-csv.service.js';
import type { AttendanceShiftsService } from './attendance-shifts.service.js';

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

describe('AttendanceShiftCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers, day kinds and states and writes times in Taiwan time', async () => {
    const attendanceShiftsService = {
      exportShifts: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          teamName: 'Bar',
          dayKind: 'workday',
          startsAt: new Date('2026-01-05T01:00:00Z'),
          endsAt: new Date('2026-01-05T09:00:00Z'),
          clockInAt: new Date('2026-01-05T00:58:00Z'),
          clockOutAt: new Date('2026-01-05T09:02:30Z'),
          state: 'completed',
        },
        {
          employeeName: 'Ben',
          employeeEmail: 'ben@example.com',
          teamName: null,
          dayKind: 'restDay',
          startsAt: new Date('2026-01-10T16:00:00Z'),
          endsAt: new Date('2026-01-10T20:00:00Z'),
          clockInAt: null,
          clockOutAt: null,
          state: 'scheduled',
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceShiftCsvService(
      attendanceShiftsService as unknown as AttendanceShiftsService,
      i18n,
    );
    const query = { filterField: 'dayKind', filterOperator: 'is' } as const;

    const csv = await service.shifts(actor, query);

    expect(attendanceShiftsService.exportShifts).toHaveBeenCalledWith(
      actor,
      query,
    );
    expect(csv).toBe(
      '﻿員工,電子信箱,團隊,日期類型,班次開始,班次結束,上班打卡,下班打卡,狀態\r\n' +
        'Amy,amy@example.com,Bar,工作日,2026-01-05 09:00:00,2026-01-05 17:00:00,2026-01-05 08:58:00,2026-01-05 17:02:30,已下班\r\n' +
        'Ben,ben@example.com,,休息日,2026-01-11 00:00:00,2026-01-11 04:00:00,,,未上班\r\n',
    );
  });
});
