import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceLeaveBalanceCsvService } from './attendance-leave-balance-csv.service.js';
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

describe('AttendanceLeaveBalanceCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers and statutory leave names, writes minutes and writes period times in Taiwan time', async () => {
    const attendanceLeavesService = {
      exportLeaveBalances: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          leaveTypeName: '特休',
          leaveTypeStatutoryKind: 'annual',
          year: 2026,
          startsAt: new Date('2025-12-31T16:00:00Z'),
          endsAt: new Date('2026-12-31T16:00:00Z'),
          grantedMinutes: 4800,
          usedMinutes: 480,
          remainingMinutes: 4320,
        },
        {
          employeeName: 'Ben',
          employeeEmail: 'ben@example.com',
          leaveTypeName: 'Birthday, paid',
          leaveTypeStatutoryKind: 'custom',
          year: 2026,
          startsAt: null,
          endsAt: null,
          grantedMinutes: 480,
          usedMinutes: 0,
          remainingMinutes: 480,
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceLeaveBalanceCsvService(
      attendanceLeavesService as unknown as AttendanceLeavesService,
      i18n,
    );
    const query = { filterField: 'year', filterOperator: '=' } as const;

    const csv = await service.leaveBalances(actor, query);

    expect(attendanceLeavesService.exportLeaveBalances).toHaveBeenCalledWith(
      actor,
      query,
    );
    expect(csv).toBe(
      '﻿員工,電子信箱,假別,年度,期間開始,期間結束,核給額度,已用額度,剩餘額度,單位\r\n' +
        'Amy,amy@example.com,特別休假,2026,2026-01-01 00:00:00,2027-01-01 00:00:00,4800,480,4320,分鐘\r\n' +
        'Ben,ben@example.com,"Birthday, paid",2026,,,480,0,480,分鐘\r\n',
    );
  });
});
