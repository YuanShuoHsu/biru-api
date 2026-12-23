import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  csvTranslator,
  platformTime,
  toCsv,
} from '../reports/report-csv.service.js';

import { ChecklistRunsService } from './checklist-runs.service.js';
import type {
  ChecklistRunDto,
  ChecklistRunExportQueryDto,
} from './dto/checklist-run.dto.js';

type ChecklistRunItem = ChecklistRunDto['items'][number];

@Injectable()
export class ChecklistRunCsvService {
  constructor(
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly runsService: ChecklistRunsService,
  ) {}

  async runs(
    organizationId: string,
    query: ChecklistRunExportQueryDto,
  ): Promise<string> {
    const runs = await this.runsService.exportRuns(organizationId, query);
    const { lang, t } = csvTranslator(this.i18n);

    const typeOrRange = ({ type, minValue, maxValue }: ChecklistRunItem) => {
      if (type === 'check' || (minValue === null && maxValue === null))
        return this.i18n.t(`common.reports.checklistItemTypes.${type}`, {
          lang,
        });

      const bounds =
        maxValue === null ? 'min' : minValue === null ? 'max' : 'both';
      return this.i18n.t(`common.reports.checklistItemRanges.${bounds}`, {
        args: { max: maxValue, min: minValue },
        lang,
      });
    };
    const result = ({ checked, value }: ChecklistRunItem) =>
      checked === null
        ? value
        : this.i18n.t(
            `common.reports.checklistItemResults.${checked ? 'checked' : 'unchecked'}`,
            { lang },
          );
    const outOfRangeLabel = ({ value, outOfRange }: ChecklistRunItem) =>
      value === null
        ? null
        : this.i18n.t(
            `common.reports.checklistOutOfRange.${outOfRange ? 'yes' : 'no'}`,
            { lang },
          );

    return toCsv([
      [
        t('businessDate'),
        t('checklist'),
        t('checklistTiming'),
        t('checklistItem'),
        t('checklistTypeOrRange'),
        t('checklistResult'),
        t('unit'),
        t('outOfRange'),
        t('actionNote'),
        t('filledBy'),
        t('email'),
        t('filledAt'),
      ],
      ...runs.flatMap(({ businessDate, items, name, timing }) =>
        items.map((item) => [
          businessDate,
          name,
          this.i18n.t(`common.reports.checklistTimings.${timing}`, { lang }),
          item.label,
          typeOrRange(item),
          result(item),
          item.unit,
          outOfRangeLabel(item),
          item.actionNote,
          item.filledByName,
          item.filledByEmail,
          platformTime(item.filledAt),
        ]),
      ),
    ]);
  }
}
