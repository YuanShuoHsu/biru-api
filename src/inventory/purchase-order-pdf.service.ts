import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import type { Language } from '../db/schema/enums.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { localize } from '../menus/menus-public.service.js';
import {
  BLUE_GREY,
  BOLD,
  type Cmyk,
  createFontText,
  createPdfDocument,
  INK,
  mm,
  MUTED,
  px,
  REGULAR,
  type TextStyle,
} from '../menus/menu-pdf-layout.js';

import type { PurchaseOrderResponseDto } from './dto/purchase-order.dto.js';
import { badRequestError } from './inventory-errors.js';

type PdfLabel =
  keyof I18nTranslations['common']['inventory']['purchaseOrderPdf'];

const MARGIN_X = mm(20);
const MARGIN_Y = mm(16);
const CELL_GAP = mm(4);
const ROW_GAP = mm(2.5);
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
    const money = new Intl.NumberFormat(lang, {
      style: 'currency',
      currency: order.priceCurrency,
      trailingZeroDisplay: 'stripIfInteger',
    });
    const price = (value: number | null) =>
      value === null ? '—' : money.format(value);
    const quantity = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });

    const { doc, output } = createPdfDocument('A4', t('title'), lang);
    const { width: pageWidth, height: pageHeight } = doc.page;
    const width = pageWidth - MARGIN_X * 2;
    const { style, layout, draw } = createFontText(doc, lang, (text) =>
      badRequestError('purchaseOrderPdfUnsupportedCharacter', undefined, {
        text,
      }),
    );

    let y = MARGIN_Y;
    const ensure = (height: number, onNewPage?: () => void) => {
      if (y + height <= pageHeight - MARGIN_Y) return;
      doc.addPage();
      y = MARGIN_Y;
      onNewPage?.();
    };
    const paragraph = (
      text: string,
      weight: string,
      size: number,
      color: Cmyk,
      textStyle: TextStyle = { width },
    ) => {
      style(weight, size, color);
      const { lines, height } = layout(text, textStyle);
      ensure(height);
      draw(lines, MARGIN_X, y, textStyle);
      y += height;
    };

    paragraph(storeName, BOLD, px(24), BLUE_GREY);
    y += px(4);
    paragraph(
      t(order.status === 'cancelled' ? 'cancelled' : 'title'),
      BOLD,
      px(18),
      INK,
    );
    y += mm(4);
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
    y += mm(6);

    const widths = [
      width -
        NUMBER_COLUMN_WIDTHS.reduce((sum, column) => sum + column, 0) -
        CELL_GAP * NUMBER_COLUMN_WIDTHS.length,
      ...NUMBER_COLUMN_WIDTHS,
    ];
    const xs = widths.map((_, index) =>
      widths
        .slice(0, index)
        .reduce((x, column) => x + column + CELL_GAP, MARGIN_X),
    );
    const row = (cells: string[], weight: string, color: Cmyk) => {
      style(weight, px(12), color);
      const laid = cells.map((text, index) =>
        layout(text, { width: widths[index] }),
      );
      const height = Math.max(...laid.map((cell) => cell.height));
      const drawRow = () => {
        style(weight, px(12), color);
        laid.forEach((cell, index) =>
          draw(cell.lines, xs[index], y, {
            width: widths[index],
            align: index === 0 ? 'left' : 'right',
          }),
        );
        y += height;
      };
      return { height, drawRow };
    };
    const rule = () => {
      y += ROW_GAP;
      doc
        .strokeColor(MUTED)
        .lineWidth(px(0.75))
        .moveTo(MARGIN_X, y)
        .lineTo(MARGIN_X + width, y)
        .stroke();
      y += ROW_GAP;
    };
    const header = () => {
      row(
        (
          [
            'ingredient',
            'package',
            'quantity',
            'unitPrice',
            'subtotal',
          ] as const
        ).map((key) => t(key)),
        BOLD,
        MUTED,
      ).drawRow();
      rule();
    };

    header();
    for (const item of order.items) {
      const unitPrice = item.unitPrice === null ? null : Number(item.unitPrice);
      const unit = this.i18n.t(
        `mail.low_stock_digest.units.${item.packageUnitCode}`,
        { lang },
      );
      const { height, drawRow } = row(
        [
          localize(item.ingredientName, lang) ?? '',
          `${quantity.format(Number(item.packageQuantity))} ${unit}`,
          quantity.format(Number(item.quantity)),
          price(unitPrice),
          price(unitPrice === null ? null : unitPrice * Number(item.quantity)),
        ],
        REGULAR,
        INK,
      );
      ensure(height, header);
      drawRow();
      y += ROW_GAP;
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
      y += mm(6);
      paragraph(t('note', { note: order.note }), REGULAR, px(12), INK);
    }

    doc.end();

    return output;
  }
}
