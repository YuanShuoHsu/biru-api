import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeaveCaseCsvService } from './attendance-leave-case-csv.service.js';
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

describe('AttendanceLeaveCaseCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers, statutory leave names and units, writes calendar leave in days and other leave in whole minutes and writes times in Taiwan time', async () => {
    const attendanceLeavesService = {
      exportLeaveCases: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          leaveTypeName: '生產假',
          leaveTypeStatutoryKind: 'maternity',
          reference: 'M-1',
          eventDate: new Date('2026-01-31T16:00:00Z'),
          startsAt: new Date('2026-01-31T16:00:00Z'),
          endsAt: new Date('2026-03-28T16:00:00Z'),
          grantedMinutes: 80640,
          usedMinutes: 2880,
          calendarLeave: true,
          paidPercent: 100,
          reason: '生產',
        },
        {
          employeeName: 'Ben',
          employeeEmail: 'ben@example.com',
          leaveTypeName: 'Birthday',
          leaveTypeStatutoryKind: 'custom',
          reference: null,
          eventDate: new Date('2026-02-28T16:00:00Z'),
          startsAt: new Date('2026-03-01T01:00:00Z'),
          endsAt: new Date('2026-03-01T09:30:00Z'),
          grantedMinutes: 480,
          usedMinutes: 20,
          calendarLeave: false,
          paidPercent: 50,
          reason: '生日, 休息',
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceLeaveCaseCsvService(
      attendanceLeavesService as unknown as AttendanceLeavesService,
      i18n,
    );
    const query = {
      filterField: 'leaveTypeStatutoryKind',
      filterOperator: 'is',
    } as const;

    const csv = await service.leaveCases(actor, query);

    expect(attendanceLeavesService.exportLeaveCases).toHaveBeenCalledWith(
      actor,
      query,
    );
    expect(csv).toBe(
      '﻿員工,電子信箱,假別,事件編號,事件日期,請假開始,請假結束,核給額度,已用額度,單位,給薪比例（%）,原因\r\n' +
        'Amy,amy@example.com,產假,M-1,2026-02-01,2026-02-01 00:00:00,2026-03-29 00:00:00,56,2,天,100,生產\r\n' +
        'Ben,ben@example.com,Birthday,,2026-03-01,2026-03-01 09:00:00,2026-03-01 17:30:00,480,20,分鐘,50,"生日, 休息"\r\n',
    );
  });
});
