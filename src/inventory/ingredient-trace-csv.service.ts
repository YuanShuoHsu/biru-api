import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';
import { localize } from '../menus/menus-public.service.js';
import {
  csvTranslator,
  platformTime,
  toCsv,
} from '../reports/report-csv.service.js';

import type { LotTraceScope } from './dto/ingredient-trace.dto.js';
import { IngredientTraceService } from './ingredient-trace.service.js';

@Injectable()
export class IngredientTraceCsvService {
  constructor(
    private readonly i18n: I18nService<I18nTranslations>,
    private readonly ingredientTraceService: IngredientTraceService,
  ) {}

  async orders(
    organizationId: string,
    lotId: string,
    scope?: LotTraceScope,
  ): Promise<string> {
    const { data, lots } = await this.ingredientTraceService.traceLotForExport(
      organizationId,
      lotId,
      scope,
    );
    const { lang, t } = csvTranslator(this.i18n);
    const [{ expiresOn, ingredientName, receivedAt, supplierLotNumber }] = lots;

    return toCsv([
      [
        t('ingredient'),
        t('supplierLotNumber'),
        t('expiresOn'),
        t('receivedAt'),
        t('orderNumber'),
        t('orderedAt'),
        t('orderStatus'),
        t('possibleItems'),
        t('traceBasis'),
      ],
      ...data.map((row) => [
        localize(ingredientName, lang),
        supplierLotNumber,
        expiresOn,
        platformTime(receivedAt),
        row.confirmationNumber,
        platformTime(row.orderDate),
        this.i18n.t(`common.reports.orderStatuses.${row.orderStatus}`, {
          lang,
        }),
        row.items
          .map(({ name, orderQuantity }) => `${name} × ${orderQuantity}`)
          .join('; '),
        this.i18n.t(
          `common.reports.lotTraceBases.${row.allocations.length ? 'allocated' : 'period'}`,
          { lang },
        ),
      ]),
    ]);
  }
}
