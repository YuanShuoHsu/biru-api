import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import type { Language } from '../db/schema/enums.js';
import type { UnitCode } from '../db/schema/inventory.js';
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

import type {
  RecipeIngredientResponseDto,
  RecipeResponseDto,
} from './dto/recipe-response.dto.js';
import { badRequestError } from './inventory-errors.js';

type PdfLabel = keyof I18nTranslations['common']['inventory']['recipePdf'];

export type PdfRecipe = RecipeResponseDto & {
  recipeIngredients: RecipeIngredientResponseDto[];
};

const SECTIONS = ['menuItems', 'modifiers', 'intermediates'] as const;
const sectionOf = ({ menuItemId, modifierId }: PdfRecipe) =>
  menuItemId ? 'menuItems' : modifierId ? 'modifiers' : 'intermediates';

const MARGIN_X = mm(20);
const MARGIN_Y = mm(16);
const CELL_GAP = mm(4);
const ROW_GAP = mm(2.5);
const STEP_NUMBER_WIDTH = mm(8);
const QUANTITY_COLUMN_WIDTH = mm(30);
const PRICE_COLUMN_WIDTHS = [mm(30), mm(26)];

export const recipePdfName = (id: string) => `recipe-${id}`;
export const recipeBookPdfName = (slug: string) =>
  `recipes-${encodeURIComponent(slug)}`;

@Injectable()
export class RecipePdfService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(i18n: I18nService<I18nTranslations>) {
    this.i18n = withLiteralArgs(i18n);
  }

  async render(
    store: { name: string; currency: string },
    recipes: PdfRecipe[],
    canReadPurchasing: boolean,
    lang: Language,
  ): Promise<Buffer> {
    const t = (key: PdfLabel, args?: Record<string, string>) =>
      this.i18n.t(`common.inventory.recipePdf.${key}`, { lang, args });
    const unitOf = (code: UnitCode) =>
      this.i18n.t(`mail.low_stock_digest.units.${code}`, { lang });
    const money = new Intl.NumberFormat(lang, {
      style: 'currency',
      currency: store.currency,
      trailingZeroDisplay: 'stripIfInteger',
    });
    const unitMoney = new Intl.NumberFormat(lang, {
      style: 'currency',
      currency: store.currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 4,
    });
    const price = (value: number | null | undefined) =>
      value == null ? '—' : money.format(value);
    const quantity = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });
    const percent = new Intl.NumberFormat(lang, {
      style: 'percent',
      maximumFractionDigits: 1,
    });
    const collator = new Intl.Collator(lang);
    const nameOf = (entry: PdfRecipe) => localize(entry.name, lang) ?? '';
    const sorted = [...recipes].sort(
      (a, b) =>
        SECTIONS.indexOf(sectionOf(a)) - SECTIONS.indexOf(sectionOf(b)) ||
        collator.compare(nameOf(a), nameOf(b)),
    );

    const { doc, output } = createPdfDocument('A4', t('title'), lang);
    const { width: pageWidth, height: pageHeight } = doc.page;
    const width = pageWidth - MARGIN_X * 2;
    const { style, layout, draw } = createFontText(doc, lang, (text) =>
      badRequestError('recipePdfUnsupportedCharacter', undefined, { text }),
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

    const fixedWidths = canReadPurchasing
      ? [QUANTITY_COLUMN_WIDTH, ...PRICE_COLUMN_WIDTHS]
      : [QUANTITY_COLUMN_WIDTH];
    const widths = [
      width -
        fixedWidths.reduce((sum, column) => sum + column, 0) -
        CELL_GAP * fixedWidths.length,
      ...fixedWidths,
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
        (canReadPurchasing
          ? (['ingredient', 'quantity', 'unitPrice', 'subtotal'] as const)
          : (['ingredient', 'quantity'] as const)
        ).map((key) => t(key)),
        BOLD,
        MUTED,
      ).drawRow();
      rule();
    };

    if (sorted.length === 0) {
      paragraph(store.name, BOLD, px(24), BLUE_GREY);
      y += px(4);
      paragraph(t('title'), BOLD, px(18), INK);
      y += mm(4);
      paragraph(t('empty'), REGULAR, px(12), INK);
    }

    sorted.forEach((entry, index) => {
      if (index > 0) {
        doc.addPage();
        y = MARGIN_Y;
      }

      paragraph(store.name, BOLD, px(14), BLUE_GREY);
      paragraph(t(sectionOf(entry)), REGULAR, px(12), MUTED);
      y += px(4);
      paragraph(nameOf(entry), BOLD, px(22), INK);
      y += mm(4);

      const servingCost =
        entry.cost == null ? null : entry.cost / entry.recipeYield;
      paragraph(
        [
          t('recipeYield', { count: String(entry.recipeYield) }),
          entry.recipeYieldQuantity &&
            entry.recipeYieldUnitCode &&
            t('yieldQuantity', {
              quantity: quantity.format(Number(entry.recipeYieldQuantity)),
              unit: unitOf(entry.recipeYieldUnitCode),
            }),
          entry.shelfLifeDays &&
            t('shelfLifeDays', { days: String(entry.shelfLifeDays) }),
          ...(canReadPurchasing
            ? [
                t('totalCost', { cost: price(entry.cost) }),
                t('costPerServing', { cost: price(servingCost) }),
                ...(entry.menuItemId
                  ? [
                      t('price', { price: price(entry.price) }),
                      t('grossMargin', {
                        rate:
                          entry.price && servingCost !== null
                            ? percent.format(
                                (entry.price - servingCost) / entry.price,
                              )
                            : '—',
                      }),
                    ]
                  : []),
              ]
            : []),
        ]
          .filter(Boolean)
          .join('\n'),
        REGULAR,
        px(12),
        INK,
      );
      y += mm(6);

      header();
      for (const material of entry.recipeIngredients) {
        const unit = unitOf(material.unitCode);
        const { height, drawRow } = row(
          [
            localize(material.ingredientName, lang) ?? '',
            `${quantity.format(Number(material.requiredQuantity))} ${unit}`,
            ...(canReadPurchasing
              ? [
                  material.unitPrice == null
                    ? '—'
                    : `${unitMoney.format(material.unitPrice)}/${unit}`,
                  price(material.cost),
                ]
              : []),
          ],
          REGULAR,
          INK,
        );
        ensure(height, header);
        drawRow();
        y += ROW_GAP;
      }

      const steps = (entry.recipeInstructions ?? []).flatMap(
        (step) => localize(step, lang) ?? [],
      );
      if (steps.length === 0) return;

      y += mm(4);
      paragraph(t('instructions'), BOLD, px(14), INK);
      y += ROW_GAP;
      steps.forEach((step, stepIndex) => {
        style(REGULAR, px(12), INK);
        const number = layout(`${stepIndex + 1}.`, {
          width: STEP_NUMBER_WIDTH,
        });
        const textStyle = { width: width - STEP_NUMBER_WIDTH };
        const text = layout(step, textStyle);
        ensure(text.height);
        draw(number.lines, MARGIN_X, y, { width: STEP_NUMBER_WIDTH });
        draw(text.lines, MARGIN_X + STEP_NUMBER_WIDTH, y, textStyle);
        y += text.height + ROW_GAP;
      });
    });

    doc.end();

    return output;
  }
}
