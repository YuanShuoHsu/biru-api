import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import { PRODUCT_NAME } from '../common/constants/product.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import type { Allergen, Language } from '../db/schema/enums.js';
import { menu as menuTable } from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { VegetarianCategory } from '../inventory/recipe-labels.js';

import type { OrderMenuResponseDto } from './dto/order-menu-response.dto.js';
import { badRequestError, notFoundError } from './menu-errors.js';
import {
  BLUE_GREY,
  BOLD,
  createFontText,
  createPdfDocument,
  drawLogoMark,
  INK,
  logoMarkHeight,
  mm,
  MUTED,
  px,
  REGULAR,
  type TextStyle,
} from './menu-pdf-layout.js';
import { localize, PublicMenusService } from './menus-public.service.js';

type Section = OrderMenuResponseDto['sections'][number];
type Item = Section['menuItems'][number];
type Modifier = Item['modifierGroups'][number]['modifiers'][number];
type PdfLabel =
  | 'addOns'
  | 'allergenList'
  | 'allergens'
  | 'beefOrigin'
  | 'currency'
  | 'geneticallyModified'
  | 'labelSeparator'
  | 'listSeparator'
  | 'option'
  | 'porkOrigin'
  | 'separator'
  | 'withOption'
  | `allergen.${Allergen}`
  | `vegetarian.${VegetarianCategory}`;

// 法定標示（豬牛肉原產地、基因改造）要以中文標示，菜單註記字體長寬不得小於 4 公釐
// https://mohw.gov.tw/dl-63892-94470528-e286-4160-bb39-73e80ef94511.html
// https://www.mohw.gov.tw/cp-2704-24112-1.html
const LEGAL_LANGUAGE: Language = 'zh-TW';
const LEGAL_NOTE_SIZE = mm(4);

const MARGIN_X = mm(20);
const MARGIN_Y = mm(16);
const BLOCK_GAP = mm(8);
const ITEM_GAP = mm(3);
const COLUMN_GAP = mm(12);
const NOTE_GAP = mm(6);
const LOGO_WIDTH = mm(26);
const LOGO_GAP = mm(6);

const isListedOn = (item: Item) => (modifier: Modifier) =>
  !modifier.requiredModifiersMissing &&
  !item.excludedModifierIds.includes(modifier.id);

type FontText = ReturnType<typeof createFontText>;

const drawStoreHeader = (
  doc: PDFKit.PDFDocument,
  { style, layout, draw: drawLines }: FontText,
  storeName: string,
  width: number,
): number => {
  let y = MARGIN_Y;
  const logoHeight = logoMarkHeight(LOGO_WIDTH);
  const titleX = MARGIN_X + LOGO_WIDTH + LOGO_GAP;
  const titleWidth = width - LOGO_WIDTH - LOGO_GAP;
  const paragraph = (text: string, textStyle: TextStyle, draw: boolean) => {
    const { lines, height } = layout(text, textStyle);
    if (draw) drawLines(lines, titleX, y, textStyle);
    y += height;
  };
  const title = (draw: boolean) => {
    style(BOLD, px(34), BLUE_GREY);
    paragraph(
      storeName,
      { width: titleWidth, characterSpacing: px(34) * 0.3 },
      draw,
    );
    y += px(6);
    style(REGULAR, px(12), BLUE_GREY);
    paragraph(
      PRODUCT_NAME.toUpperCase(),
      { width: titleWidth, characterSpacing: px(12) * 0.4 },
      draw,
    );
  };
  title(false);
  const titleHeight = y - MARGIN_Y;
  drawLogoMark(
    doc,
    MARGIN_X,
    MARGIN_Y + Math.max(0, (titleHeight - logoHeight) / 2),
    LOGO_WIDTH,
  );
  y = MARGIN_Y + Math.max(0, (logoHeight - titleHeight) / 2);
  title(true);

  return MARGIN_Y + Math.max(logoHeight, titleHeight);
};

@Injectable()
export class MenuPdfService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
    private readonly publicMenusService: PublicMenusService,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  async orderMenu(organizationId: string, lang: Language): Promise<Buffer> {
    const [menu, store] = await Promise.all([
      this.publicMenusService.findOrderMenu(organizationId, lang),
      this.db.query.organization.findFirst({
        columns: { name: true },
        where: eq(organization.id, organizationId),
      }),
    ]);
    if (!menu || !store) throw notFoundError('menuNotFound');

    const legalMenu =
      lang === LEGAL_LANGUAGE
        ? menu
        : await this.publicMenusService.findOrderMenu(
            organizationId,
            LEGAL_LANGUAGE,
          );
    const legalModifierNames = new Map(
      (legalMenu?.sections ?? []).flatMap(({ menuItems }) =>
        menuItems.flatMap(({ modifierGroups }) =>
          modifierGroups.flatMap(({ modifiers }) =>
            modifiers.map(({ displayName, id }) => [id, displayName] as const),
          ),
        ),
      ),
    );

    return this.render(store.name, menu, lang, legalModifierNames);
  }

  async diningRules(organizationId: string, lang: Language): Promise<Buffer> {
    const [notice, store] = await Promise.all([
      this.db.query.menu.findFirst({
        columns: { description: true, name: true },
        where: eq(menuTable.organizationId, organizationId),
      }),
      this.db.query.organization.findFirst({
        columns: { name: true },
        where: eq(organization.id, organizationId),
      }),
    ]);
    if (!notice || !store) throw notFoundError('menuNotFound');

    const rules = localize(notice.description, lang)?.trim();
    if (!rules) throw badRequestError('diningRulesMissing');

    return this.renderDiningRules(
      store.name,
      localize(notice.name, lang) ?? '',
      rules,
      lang,
    );
  }

  private renderDiningRules(
    storeName: string,
    title: string,
    rules: string,
    lang: Language,
  ): Promise<Buffer> {
    const { doc, output } = createPdfDocument('A4', storeName, lang);
    const width = doc.page.width - MARGIN_X * 2;
    const bottom = doc.page.height - MARGIN_Y;
    const text = createFontText(doc, lang, (characters) =>
      badRequestError('menuPdfUnsupportedCharacter', { text: characters }),
    );
    const { style, layout, draw: drawLines } = text;
    const headerBottom = drawStoreHeader(doc, text, storeName, width);
    const lines = rules.split(/\r?\n/).map((line) => line.trim());

    const drawBody = (draw: boolean) => {
      let y = headerBottom + BLOCK_GAP;
      const paragraph = (value: string, textStyle: TextStyle) => {
        const laid = layout(value, textStyle);
        if (draw) drawLines(laid.lines, MARGIN_X, y, textStyle);
        y += laid.height;
      };

      style(BOLD, px(26), BLUE_GREY);
      paragraph(title, { width, characterSpacing: px(26) * 0.2 });
      y += mm(2);
      if (draw)
        doc
          .strokeColor(BLUE_GREY)
          .lineWidth(px(1))
          .moveTo(MARGIN_X, y)
          .lineTo(MARGIN_X + width, y)
          .stroke();
      y += px(1) + NOTE_GAP;

      for (const [index, line] of lines.entries()) {
        if (!line) {
          y += NOTE_GAP;
          continue;
        }
        if (index === 0 && line.startsWith('#')) style(BOLD, px(16), BLUE_GREY);
        else if (line.startsWith('【')) style(BOLD, px(17), BLUE_GREY);
        else style(REGULAR, px(15), INK);
        paragraph(line, { width });
        y += mm(1);
      }

      return y;
    };

    if (drawBody(false) > bottom)
      throw badRequestError('diningRulesPdfTooLong');
    drawBody(true);

    doc.end();

    return output;
  }

  private render(
    storeName: string,
    menu: OrderMenuResponseDto,
    lang: Language,
    legalModifierNames: Map<string, string>,
  ): Promise<Buffer> {
    const translator =
      (language: Language) => (key: PdfLabel, args?: Record<string, string>) =>
        this.i18n.t(`common.menus.pdf.${key}`, { lang: language, args });
    const t = translator(lang);
    const price = new Intl.NumberFormat(lang);
    const surcharge = new Intl.NumberFormat(lang, {
      signDisplay: 'exceptZero',
    });
    const withSurcharge = (name: string, amount: string | null) =>
      Number(amount)
        ? `${name}\u00a0${surcharge.format(Number(amount))}`
        : name;
    const option = (name: string, values: string[]) =>
      t('option', { name, values: values.join(t('separator')) });

    const { doc, output } = createPdfDocument('A4', storeName, lang);
    const { width: pageWidth, height: pageHeight } = doc.page;
    const width = pageWidth - MARGIN_X * 2;
    const fontText = createFontText(doc, lang, (text) =>
      badRequestError('menuPdfUnsupportedCharacter', { text }),
    );
    const { style, layout, draw: drawLines } = fontText;

    const currencyName =
      new Intl.DisplayNames([lang], { type: 'currency' }).of(menu.currency) ??
      menu.currency;
    style(REGULAR, px(11), MUTED);
    const currencyNote = layout(t('currency', { currency: currencyName }), {
      width,
    });
    const currencyWidth = Math.max(
      ...currencyNote.lines.map((line) => line.width),
    );
    const allergenNoteStyle: TextStyle = {
      width: width - currencyWidth - COLUMN_GAP,
      align: 'right',
    };
    const allergenNote = layout(t('allergens'), allergenNoteStyle);
    const footerY =
      pageHeight -
      MARGIN_Y -
      Math.max(currencyNote.height, allergenNote.height);
    drawLines(currencyNote.lines, MARGIN_X, footerY, { width });
    drawLines(
      allergenNote.lines,
      MARGIN_X + currencyWidth + COLUMN_GAP,
      footerY,
      allergenNoteStyle,
    );

    let y = drawStoreHeader(doc, fontText, storeName, width);
    const paragraph = (
      text: string,
      x: number,
      textStyle: TextStyle,
      draw = true,
    ) => {
      const { lines, height } = layout(text, textStyle);
      if (draw) drawLines(lines, x, y, textStyle);
      y += height;
    };

    const columnWidth = (width - COLUMN_GAP) / 2;
    const columnTop = y + BLOCK_GAP;
    const columnHeight = footerY - BLOCK_GAP - columnTop;

    const notesOf = (item: Item) => {
      const addOnItems = [
        ...new Map(
          item.addOns
            .flatMap(({ menuItems }) => menuItems)
            .map((addOn) => [addOn.id, addOn]),
        ).values(),
      ];
      return [
        ...item.modifierGroups
          .map(({ displayName, modifiers }) => ({
            displayName,
            modifiers: modifiers.filter(isListedOn(item)),
          }))
          .filter(({ modifiers }) => modifiers.length > 0)
          .map(({ displayName, modifiers }) =>
            option(
              displayName,
              modifiers.map((modifier) =>
                withSurcharge(modifier.displayName, modifier.priceAdjustment),
              ),
            ),
          ),
        ...(addOnItems.length > 0
          ? [
              option(
                t('addOns'),
                addOnItems.map((addOn) =>
                  withSurcharge(addOn.name, addOn.offers[0]?.price ?? null),
                ),
              ),
            ]
          : []),
      ];
    };

    const labelsOf = (item: Item, language: Language) => {
      const tl = translator(language);
      const regionNames = new Intl.DisplayNames([language], { type: 'region' });
      const list = (values: string[]) => values.join(tl('listSeparator'));
      const modifierSources = item.modifierGroups
        .flatMap(({ modifiers }) => modifiers)
        .filter(isListedOn(item))
        .filter(({ labels }) => labels.derivable)
        .map(({ displayName, id, labels }) => ({
          labels,
          name:
            language === lang
              ? displayName
              : (legalModifierNames.get(id) ?? displayName),
        }));
      // 品項本身的標示照列，選項才有的部分加註選項名稱
      const describe = <T extends string>(
        pick: (labels: Item['labels']) => T[],
        format: (value: T) => string,
      ) => {
        const baseValues = item.labels.derivable ? pick(item.labels) : [];
        return [
          ...(baseValues.length ? [list(baseValues.map(format))] : []),
          ...modifierSources.flatMap(({ labels, name }) => {
            const extra = pick(labels).filter(
              (value) => !baseValues.includes(value),
            );
            return extra.length
              ? [tl('withOption', { values: list(extra.map(format)), name })]
              : [];
          }),
        ].join(tl('labelSeparator'));
      };
      const country = (code: string) => regionNames.of(code) ?? code;

      const pork = describe(
        ({ animalOrigins }) => animalOrigins.pork ?? [],
        country,
      );
      const beef = describe(
        ({ animalOrigins }) => animalOrigins.beef ?? [],
        country,
      );
      const geneticallyModified = describe(
        (labels) => (labels.geneticallyModified ? ['geneticallyModified'] : []),
        () => tl('geneticallyModified'),
      );
      const allergens = describe(
        (labels) => labels.allergens,
        (allergen) => tl(`allergen.${allergen}`),
      );
      const vegetarianCategory = item.labels.derivable
        ? item.labels.vegetarianCategory
        : null;

      return {
        legal: [
          ...(pork ? [tl('porkOrigin', { values: pork })] : []),
          ...(beef ? [tl('beefOrigin', { values: beef })] : []),
          ...(geneticallyModified ? [geneticallyModified] : []),
        ],
        voluntary: [
          ...(allergens ? [tl('allergenList', { values: allergens })] : []),
          ...(vegetarianCategory
            ? [tl(`vegetarian.${vegetarianCategory}`)]
            : []),
        ].join(tl('labelSeparator')),
      };
    };

    const drawSection = (
      section: Section,
      x: number,
      top: number,
      draw: boolean,
    ) => {
      y = top;
      style(BOLD, px(15), BLUE_GREY);
      paragraph(
        section.name,
        x,
        { width: columnWidth, characterSpacing: px(15) * 0.3 },
        draw,
      );
      y += mm(2);
      if (draw)
        doc
          .strokeColor(BLUE_GREY)
          .lineWidth(px(1))
          .moveTo(x, y)
          .lineTo(x + columnWidth, y)
          .stroke();
      y += px(1);
      if (section.description) {
        y += ITEM_GAP;
        style(REGULAR, px(12.5), MUTED);
        paragraph(section.description, x, { width: columnWidth }, draw);
      }

      const itemNotes = section.menuItems.map((item) => [
        ...new Set(notesOf(item)),
      ]);
      const sharedNotes =
        itemNotes.length > 1
          ? itemNotes[0].filter((note) =>
              itemNotes.every((notes) => notes.includes(note)),
            )
          : [];

      for (const [index, item] of section.menuItems.entries()) {
        y += ITEM_GAP;
        const listPrice = item.offers[0]?.price;
        const priceText = listPrice ? price.format(Number(listPrice)) : '';
        style(REGULAR, px(16), INK);
        const priceStyle: TextStyle = { width: columnWidth, align: 'right' };
        const priceLayout = layout(priceText, priceStyle);
        const name = layout(item.name, {
          width: columnWidth - (priceLayout.lines[0]?.width ?? 0) - mm(4),
        });
        if (draw) {
          drawLines(priceLayout.lines, x, y, priceStyle);
          drawLines(name.lines, x, y, { width: columnWidth });
        }
        y += Math.max(priceLayout.height, name.height);

        const notes = itemNotes[index].filter(
          (note) => !sharedNotes.includes(note),
        );
        const labels = labelsOf(item, lang);
        style(REGULAR, px(12.5), MUTED);
        for (const text of [
          item.description,
          notes.join('\n'),
          labels.voluntary,
          ...(lang === LEGAL_LANGUAGE ? [] : labels.legal),
        ]) {
          if (!text) continue;
          y += mm(1);
          paragraph(text, x, { width: columnWidth }, draw);
        }
        style(REGULAR, LEGAL_NOTE_SIZE, INK);
        for (const text of lang === LEGAL_LANGUAGE
          ? labels.legal
          : labelsOf(item, LEGAL_LANGUAGE).legal) {
          y += mm(1);
          paragraph(text, x, { width: columnWidth }, draw);
        }
      }

      if (sharedNotes.length > 0) {
        y += NOTE_GAP;
        style(REGULAR, px(12.5), MUTED);
        paragraph(sharedNotes.join('\n'), x, { width: columnWidth }, draw);
      }

      return y - top;
    };

    const heights = menu.sections.map((section) =>
      drawSection(section, MARGIN_X, 0, false),
    );
    const stackHeight = (stack: number[]) =>
      stack.reduce((sum, height) => sum + height + BLOCK_GAP, -BLOCK_GAP);
    const [split, tallest] = heights.reduce<[number, number]>(
      (best, _, index) => {
        const height = Math.max(
          stackHeight(heights.slice(0, index)),
          stackHeight(heights.slice(index)),
        );
        return height < best[1] ? [index, height] : best;
      },
      [heights.length, stackHeight(heights)],
    );
    if (tallest > columnHeight) throw badRequestError('menuPdfTooLong');

    [menu.sections.slice(0, split), menu.sections.slice(split)].forEach(
      (column, index) => {
        const x = MARGIN_X + index * (columnWidth + COLUMN_GAP);
        column.reduce(
          (top, section) =>
            top + drawSection(section, x, top, true) + BLOCK_GAP,
          columnTop,
        );
      },
    );

    doc.end();

    return output;
  }
}
