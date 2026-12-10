import { readFileSync } from 'node:fs';

import { I18nContext, type I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { AttendanceActor } from './attendance-actor.js';
import { AttendanceParentalReturnCsvService } from './attendance-parental-return-csv.service.js';
import type { AttendanceParentalService } from './attendance-parental.service.js';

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

describe('AttendanceParentalReturnCsvService', () => {
  const actor = { organizationId: 'org', userId: 'owner' } as AttendanceActor;

  it('passes the filters on, translates headers and statuses, and writes dates in Taiwan time', async () => {
    const attendanceParentalService = {
      exportParentalReturns: vi.fn().mockResolvedValue([
        {
          employeeName: 'Amy',
          employeeEmail: 'amy@example.com',
          returnsAt: new Date('2026-03-31T16:00:00Z'),
          originalStartsAt: new Date('2025-12-31T16:00:00Z'),
          originalEndsAt: new Date('2026-06-30T16:00:00Z'),
          reason: '托育',
          status: 'approved',
          reviewReason: '同意',
        },
        {
          employeeName: 'Ben, Jr.',
          employeeEmail: 'ben@example.com',
          returnsAt: new Date('2026-05-31T16:00:00Z'),
          originalStartsAt: new Date('2026-01-31T16:00:00Z'),
          originalEndsAt: new Date('2026-07-31T16:00:00Z'),
          reason: '=家人協助',
          status: 'pending',
          reviewReason: null,
        },
      ]),
    };
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      lang: 'zh-TW',
    } as I18nContext);
    const service = new AttendanceParentalReturnCsvService(
      attendanceParentalService as unknown as AttendanceParentalService,
      i18n,
    );
    const query = {
      filterField: 'status',
      filterOperator: 'is',
      filterValue: 'approved',
    } as const;

    const csv = await service.parentalReturns(actor, query);

    expect(
      attendanceParentalService.exportParentalReturns,
    ).toHaveBeenCalledWith(actor, query);
    expect(csv).toBe(
      '﻿員工,電子信箱,復職日期,原留停開始,原留停結束,原因,狀態,審核說明\r\n' +
        'Amy,amy@example.com,2026-04-01,2026-01-01 00:00:00,2026-07-01 00:00:00,托育,已核准,同意\r\n' +
        `"Ben, Jr.",ben@example.com,2026-06-01,2026-02-01 00:00:00,2026-08-01 00:00:00,'=家人協助,待審核,\r\n`,
    );
  });
});
