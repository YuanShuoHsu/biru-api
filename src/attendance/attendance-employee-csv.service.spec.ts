import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceEmployeeCsvService } from './attendance-employee-csv.service.js';
import type { AttendanceEmployeesService } from './attendance-employees.service.js';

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

describe('AttendanceEmployeeCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers and enums, and writes dates in Taiwan time', async () => {
    const attendanceEmployeesService = {
      exportMembers: vi.fn().mockResolvedValue([
        {
          id: 'member-amy',
          name: 'Amy',
          email: 'amy@example.com',
          jobTitle: '咖啡師',
          hiredAt: new Date('2024-12-31T16:00:00Z'),
          terminatedAt: null,
          employmentType: 'partTime',
          status: 'active',
        },
        {
          id: 'member-ben',
          name: 'Ben, Jr.',
          email: 'ben@example.com',
          jobTitle: '=店長',
          hiredAt: new Date('2024-02-29T16:00:00Z'),
          terminatedAt: new Date('2025-06-29T16:00:00Z'),
          employmentType: 'fullTime',
          status: 'terminated',
        },
        {
          id: 'member-owner',
          name: 'Owner',
          email: 'owner@example.com',
          jobTitle: null,
          hiredAt: null,
          terminatedAt: null,
          employmentType: null,
          status: 'unconfigured',
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceEmployeeCsvService(
      attendanceEmployeesService as unknown as AttendanceEmployeesService,
      i18n,
    );
    const query = {
      filterField: 'status',
      filterOperator: 'is',
      filterValue: 'active',
    } as const;

    const csv = await service.members(actor, query);

    expect(attendanceEmployeesService.exportMembers).toHaveBeenCalledWith(
      actor,
      query,
    );
    expect(csv).toBe(
      '﻿員工,電子信箱,職位,到職日,離職日,工作型態,狀態\r\n' +
        'Amy,amy@example.com,咖啡師,2025-01-01,,兼職,在職\r\n' +
        `"Ben, Jr.",ben@example.com,'=店長,2024-03-01,2025-06-30,全職,已離職\r\n` +
        'Owner,owner@example.com,,,,,未設定\r\n',
    );
  });
});
