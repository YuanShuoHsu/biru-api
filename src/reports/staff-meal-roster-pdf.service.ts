import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import {
  PLATFORM_TIMEZONE,
  platformMonthStart,
} from '../common/constants/timezone.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { currencyFormat } from '../common/utils/money.js';
import type { Language } from '../db/schema/enums.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { createTablePdf } from '../inventory/table-pdf.js';
import {
  BLUE_GREY,
  BOLD,
  INK,
  mm,
  MUTED,
  px,
  REGULAR,
} from '../menus/menu-pdf-layout.js';

import { badRequestError } from './report-errors.js';
import { StaffMealReportService } from './staff-meal-report.service.js';

type PdfLabel = keyof I18nTranslations['common']['reports']['staffMealRoster'];

const SUMMARY_COLUMN_WIDTHS = [mm(18), mm(18), mm(34), mm(44)];
const DETAIL_COLUMN_WIDTHS = [mm(44), mm(16), mm(24)];
const DETAIL_HEADING_HEIGHT = mm(30);
const SIGNATURE_ROW_HEIGHT = mm(10);

@Injectable()
export class StaffMealRosterPdfService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
    private readonly staffMealReportService: StaffMealReportService,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  async render(
    organizationId: string,
    month: string,
    lang: Language,
  ): Promise<Buffer> {
    const [{ monthlyLimit, rows }, servings, [store]] = await Promise.all([
      this.staffMealReportService.getStaffMealReport(organizationId, { month }),
      this.staffMealReportService.servingsOf(organizationId, month),
      this.db
        .select({ name: organization.name, currency: organization.currency })
        .from(organization)
        .where(eq(organization.id, organizationId)),
    ]);
    const t = (key: PdfLabel, args?: Record<string, string>) =>
      this.i18n.t(`common.reports.staffMealRoster.${key}`, { lang, args });
    const money = currencyFormat(lang, store.currency);
    const [year, monthNumber] = month.split('-').map(Number);
    const monthText = new Intl.DateTimeFormat(lang, {
      year: 'numeric',
      month: 'long',
      timeZone: PLATFORM_TIMEZONE,
    }).format(platformMonthStart(year, monthNumber - 1));
    const signedAt = new Intl.DateTimeFormat(lang, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: PLATFORM_TIMEZONE,
    });
    const {
      cursor,
      doc,
      ensure,
      header,
      newPage,
      output,
      paragraph,
      rule,
      tableOf,
      tableRow,
    } = createTablePdf({
      headers: [
        t('employee'),
        t('meals'),
        t('drinks'),
        t('cost'),
        t('signature'),
      ],
      lang,
      numberColumnWidths: SUMMARY_COLUMN_WIDTHS,
      title: t('title', { month: monthText }),
      unsupportedCharacterError: (text) =>
        badRequestError('staffMealRosterPdfUnsupportedCharacter', { text }),
    });

    paragraph(store.name, BOLD, px(14), BLUE_GREY);
    cursor.y += px(4);
    paragraph(t('title', { month: monthText }), BOLD, px(20), INK);
    cursor.y += mm(4);
    paragraph(t(rows.length > 0 ? 'statement' : 'empty'), REGULAR, px(12), INK);
    cursor.y += mm(6);

    if (rows.length > 0) {
      header();
      for (const row of rows) {
        tableRow(
          [
            row.employeeName,
            String(row.meals),
            String(row.drinks),
            [
              money.format(row.cost),
              row.unpricedServings > 0 &&
                t('unpriced', { count: String(row.unpricedServings) }),
              row.nonDeductible > 0 &&
                t('nonDeductible', {
                  amount: money.format(row.nonDeductible),
                }),
            ]
              .filter(Boolean)
              .join('\n'),
            '',
          ],
          SIGNATURE_ROW_HEIGHT,
        );
        rule();
      }
      paragraph(
        t('limit', { amount: money.format(monthlyLimit) }),
        REGULAR,
        px(11),
        MUTED,
      );

      newPage();
      paragraph(t('details'), BOLD, px(18), INK);
    }

    const details = tableOf(
      [t('item'), t('signedAt'), t('quantity'), t('cost')],
      DETAIL_COLUMN_WIDTHS,
    );
    for (const { employeeId, employeeName } of rows) {
      cursor.y += mm(6);
      ensure(DETAIL_HEADING_HEIGHT);
      paragraph(employeeName, BOLD, px(14), INK);
      cursor.y += mm(2);
      details.header();
      for (const serving of servings.filter(
        (entry) => entry.employeeId === employeeId,
      ))
        details.tableRow([
          serving.menuItemName,
          signedAt.format(serving.signedAt),
          String(serving.quantity),
          serving.cost === null ? '—' : money.format(serving.cost),
        ]);
    }

    doc.end();

    return output;
  }
}
