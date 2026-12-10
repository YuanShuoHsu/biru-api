import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceHolidaySubstituteCsvService } from './attendance-holiday-substitute-csv.service.js';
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

describe('AttendanceHolidaySubstituteCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers and statuses, and writes the substitute day in Taiwan time', async () => {
    const attendanceLeavesService = {
      exportHolidaySubstitutes: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          holidayDate: '2026-02-28',
          holidayName: '和平紀念日',
          owed: true,
          substituteId: 'sub',
          substituteStartsAt: new Date('2026-03-01T16:30:00Z'),
        },
        {
          employeeName: 'Ben, Jr.',
          employeeEmail: 'ben@example.com',
          holidayDate: '2026-10-10',
          holidayName: '國慶日',
          owed: true,
          substituteId: null,
          substituteStartsAt: null,
        },
        {
          employeeName: 'Cat',
          employeeEmail: 'cat@example.com',
          holidayDate: '2026-01-01',
          holidayName: '開國紀念日',
          owed: false,
          substituteId: 'stale',
          substituteStartsAt: new Date('2026-01-05T01:00:00Z'),
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceHolidaySubstituteCsvService(
      attendanceLeavesService as unknown as AttendanceLeavesService,
      i18n,
    );
    const query = {
      year: 2026,
      filterField: 'holidayName',
      filterOperator: 'equals',
    } as const;

    const csv = await service.holidaySubstitutes(actor, query);

    expect(
      attendanceLeavesService.exportHolidaySubstitutes,
    ).toHaveBeenCalledWith(actor, query);
    expect(csv).toBe(
      '﻿員工,電子信箱,國定假日,節日,補假日,狀態\r\n' +
        'Amy,amy@example.com,2026-02-28,和平紀念日,2026-03-02,已指定\r\n' +
        '"Ben, Jr.",ben@example.com,2026-10-10,國慶日,,待指定\r\n' +
        'Cat,cat@example.com,2026-01-01,開國紀念日,2026-01-05,無須補假，請撤銷\r\n',
    );
  });
});
