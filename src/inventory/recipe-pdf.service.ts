import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { currencyFormat } from '../common/utils/money.js';
import type { Language } from '../db/schema/enums.js';
import type { UnitCode } from '../db/schema/inventory.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { localize } from '../menus/menus-public.service.js';
import {
  BLUE_GREY,
  BOLD,
  INK,
  mm,
  MUTED,
  px,
  REGULAR,
} from '../menus/menu-pdf-layout.js';

import type {
  RecipeIngredientResponseDto,
  RecipeResponseDto,
} from './dto/recipe-response.dto.js';
import { badRequestError } from './inventory-errors.js';
import { createTablePdf, MARGIN_X, ROW_GAP } from './table-pdf.js';

type PdfLabel = keyof I18nTranslations['common']['inventory']['recipePdf'];

export type PdfRecipe = RecipeResponseDto & {
  recipeIngredients: RecipeIngredientResponseDto[];
};

const SECTIONS = ['menuItems', 'modifiers', 'intermediates'] as const;
const sectionOf = ({ menuItemId, modifierId }: PdfRecipe) =>
  menuItemId ? 'menuItems' : modifierId ? 'modifiers' : 'intermediates';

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
    const money = currencyFormat(lang, store.currency);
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

    const {
      cursor,
      doc,
      draw,
      ensure,
      header,
      layout,
      newPage,
      output,
      paragraph,
      style,
      tableRow,
      width,
    } = createTablePdf({
      headers: [
        t('ingredient'),
        t('quantity'),
        ...(canReadPurchasing ? [t('unitPrice'), t('subtotal')] : []),
      ],
      lang,
      numberColumnWidths: [
        QUANTITY_COLUMN_WIDTH,
        ...(canReadPurchasing ? PRICE_COLUMN_WIDTHS : []),
      ],
      title: t('title'),
      unsupportedCharacterError: (text) =>
        badRequestError('recipePdfUnsupportedCharacter', undefined, { text }),
    });

    if (sorted.length === 0) {
      paragraph(store.name, BOLD, px(24), BLUE_GREY);
      cursor.y += px(4);
      paragraph(t('title'), BOLD, px(18), INK);
      cursor.y += mm(4);
      paragraph(t('empty'), REGULAR, px(12), INK);
    }

    sorted.forEach((entry, index) => {
      if (index > 0) newPage();

      paragraph(store.name, BOLD, px(14), BLUE_GREY);
      paragraph(t(sectionOf(entry)), REGULAR, px(12), MUTED);
      cursor.y += px(4);
      paragraph(nameOf(entry), BOLD, px(22), INK);
      cursor.y += mm(4);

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
      cursor.y += mm(6);

      header();
      for (const material of entry.recipeIngredients) {
        const unit = unitOf(material.unitCode);
        const pieces = material.approximatePieces;
        tableRow([
          localize(material.ingredientName, lang) ?? '',
          [
            `${quantity.format(Number(material.requiredQuantity))} ${unit}`,
            pieces &&
              t('approximatePieces', {
                count: quantity.format(pieces.count),
                unit: localize(pieces.unitText, lang) ?? '',
              }),
          ]
            .filter(Boolean)
            .join('\n'),
          ...(canReadPurchasing
            ? [
                material.unitPrice == null
                  ? '—'
                  : `${unitMoney.format(material.unitPrice)}/${unit}`,
                price(material.cost),
              ]
            : []),
        ]);
      }

      const steps = (entry.recipeInstructions ?? []).flatMap(
        (step) => localize(step, lang) ?? [],
      );
      if (steps.length === 0) return;

      cursor.y += mm(4);
      paragraph(t('instructions'), BOLD, px(14), INK);
      cursor.y += ROW_GAP;
      steps.forEach((step, stepIndex) => {
        style(REGULAR, px(12), INK);
        const number = layout(`${stepIndex + 1}.`, {
          width: STEP_NUMBER_WIDTH,
        });
        const textStyle = { width: width - STEP_NUMBER_WIDTH };
        const text = layout(step, textStyle);
        ensure(text.height);
        draw(number.lines, MARGIN_X, cursor.y, { width: STEP_NUMBER_WIDTH });
        draw(text.lines, MARGIN_X + STEP_NUMBER_WIDTH, cursor.y, textStyle);
        cursor.y += text.height + ROW_GAP;
      });
    });

    doc.end();

    return output;
  }
}
