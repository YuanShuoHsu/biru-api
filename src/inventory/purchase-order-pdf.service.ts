import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { currencyFormat } from '../common/utils/money.js';
import type { Language } from '../db/schema/enums.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { localize } from '../menus/menus-public.service.js';
import {
  BLUE_GREY,
  BOLD,
  INK,
  mm,
  px,
  REGULAR,
} from '../menus/menu-pdf-layout.js';

import type { PurchaseOrderResponseDto } from './dto/purchase-order.dto.js';
import { badRequestError } from './inventory-errors.js';
import { createTablePdf } from './table-pdf.js';

type PdfLabel =
  keyof I18nTranslations['common']['inventory']['purchaseOrderPdf'];

const NUMBER_COLUMN_WIDTHS = [mm(28), mm(18), mm(26), mm(28)];

export const purchaseOrderPdfName = (id: string) => `purchase-order-${id}`;

@Injectable()
export class PurchaseOrderPdfService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(i18n: I18nService<I18nTranslations>) {
    this.i18n = withLiteralArgs(i18n);
  }

  async render(
    storeName: string,
    order: PurchaseOrderResponseDto,
    lang: Language,
  ): Promise<Buffer> {
    const t = (key: PdfLabel, args?: Record<string, string>) =>
      this.i18n.t(`common.inventory.purchaseOrderPdf.${key}`, { lang, args });
    const money = currencyFormat(lang, order.priceCurrency);
    const price = (value: number | null) =>
      value === null ? '—' : money.format(value);
    const quantity = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });

    const { cursor, doc, header, output, paragraph, rule, tableRow, width } =
      createTablePdf({
        headers: [
          t('ingredient'),
          t('package'),
          t('quantity'),
          t('unitPrice'),
          t('subtotal'),
        ],
        lang,
        numberColumnWidths: NUMBER_COLUMN_WIDTHS,
        title: t('title'),
        unsupportedCharacterError: (text) =>
          badRequestError('purchaseOrderPdfUnsupportedCharacter', undefined, {
            text,
          }),
      });

    paragraph(storeName, BOLD, px(24), BLUE_GREY);
    cursor.y += px(4);
    paragraph(
      t(order.status === 'cancelled' ? 'cancelled' : 'title'),
      BOLD,
      px(18),
      INK,
    );
    cursor.y += mm(4);
    paragraph(
      [
        t('supplier', { name: order.supplierName ?? '—' }),
        t('number', { id: order.id }),
        t('submittedAt', {
          time: order.submittedAt
            ? new Intl.DateTimeFormat(lang, {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: PLATFORM_TIMEZONE,
              }).format(order.submittedAt)
            : t('draft'),
        }),
      ].join('\n'),
      REGULAR,
      px(12),
      INK,
    );
    cursor.y += mm(6);

    header();
    for (const item of order.items) {
      const unitPrice = item.unitPrice === null ? null : Number(item.unitPrice);
      const unit = this.i18n.t(
        `mail.low_stock_digest.units.${item.packageUnitCode}`,
        { lang },
      );
      tableRow([
        localize(item.ingredientName, lang) ?? '',
        `${quantity.format(Number(item.packageQuantity))} ${unit}`,
        quantity.format(Number(item.quantity)),
        price(unitPrice),
        price(unitPrice === null ? null : unitPrice * Number(item.quantity)),
      ]);
    }
    rule();

    paragraph(
      t('total', {
        total: price(
          order.totalPrice === null ? null : Number(order.totalPrice),
        ),
      }),
      BOLD,
      px(14),
      INK,
      { width, align: 'right' },
    );
    if (order.note) {
      cursor.y += mm(6);
      paragraph(t('note', { note: order.note }), REGULAR, px(12), INK);
    }

    doc.end();

    return output;
  }
}
