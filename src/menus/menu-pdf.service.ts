import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import { PRODUCT_NAME } from '../common/constants/product.js';
import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import type { Allergen, Language, SpiceLevel } from '../db/schema/enums.js';
import { menu as menuTable } from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import type { VegetarianCategory } from '../inventory/recipe-labels.js';

import type { OrderMenuResponseDto } from './dto/order-menu-response.dto.js';
import { cheapestComboSurcharge } from './combo.js';
import { findStoreDiningRules } from './dining-rules.js';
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
  | 'continued'
  | 'currency'
  | 'geneticallyModified'
  | 'incomplete'
  | 'labelSeparator'
  | 'listSeparator'
  | 'option'
  | 'porkOrigin'
  | 'priceFrom'
  | 'separator'
  | 'spiceLegend'
  | 'withOption'
  | `allergen.${Allergen}`
  | `spiceLevel.${SpiceLevel}`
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
const PAGE_NUMBER_Y = mm(10);
const LOGO_WIDTH = mm(26);
const LOGO_GAP = mm(6);
// 固定辣度用辣椒數表示，不辣不畫
const CHILI_COUNT: Record<SpiceLevel, number> = {
  NotSpicy: 0,
  MildSpicy: 1,
  LittleSpicy: 2,
  MediumSpicy: 3,
  ExtraSpicy: 4,
};
const CHILI_GAP = px(1.5);
// 辣椒圖示以 16 x 16 的路徑畫（x 約 1 到 15）：果身、蒂頭、梗
const CHILI_POD =
  'M12.6 4.6 C14.8 6.2 14.8 9.8 12.2 12.4 C9.6 15 5.4 15.8 1.8 14.6 C1.2 14.4 1.2 13.7 1.9 13.5 C5.2 12.5 7.9 10.5 9.3 7.4 C10.2 5.4 11.2 4 12.6 4.6 Z';
const CHILI_CALYX =
  'M9.6 5.6 C10.4 3.8 12.8 3.4 14.6 4.6 C13.6 5.4 12.8 5.8 12.2 6.8 C11.6 5.9 10.6 5.6 9.6 5.6 Z';
const CHILI_STEM = 'M12.2 4.8 C12.2 3 13.2 1.8 14.8 1.4';
const CHILI_ASPECT = 14 / 16;

const isListedOn = (item: Item) => (modifier: Modifier) =>
  !modifier.requiredModifiersMissing &&
  !item.excludedModifierIds.includes(modifier.id);

type ComboGroup = Item['comboGroups'][number];

// 起價已含必選群組最便宜的一項，選項只印比它多出的金額；選填的群組不含，印全額
const cheapestOf = ({
  menuItems,
  minSelectionCount,
}: Pick<ComboGroup, 'menuItems' | 'minSelectionCount'>) =>
  minSelectionCount > 0
    ? Math.min(...menuItems.map(({ surcharge }) => Number(surcharge)))
    : 0;

const isPriceVariable = ({ comboGroups }: Item) =>
  comboGroups.some((group) =>
    group.menuItems.some(
      ({ surcharge }) => Number(surcharge) > cheapestOf(group),
    ),
  );

type FontText = ReturnType<typeof createFontText>;

type Row = {
  gap: number;
  height: number;
  draw: (x: number, top: number) => void;
};
type SectionLayout = {
  heading: (continued: boolean) => Row[];
  blocks: Row[][];
};

const heightOf = (rows: Row[]) =>
  rows.reduce((sum, { gap, height }) => sum + gap + height, 0);
const sectionGap = (column: Row[]): Row[] =>
  column.length > 0 ? [{ gap: BLOCK_GAP, height: 0, draw: () => {} }] : [];
const stackOf = (sections: SectionLayout[]) =>
  sections.reduce<Row[]>(
    (column, { heading, blocks }) => [
      ...column,
      ...sectionGap(column),
      ...heading(false),
      ...blocks.flat(),
    ],
    [],
  );

const flowColumns = (sections: SectionLayout[], columnHeight: number) => {
  const columns: Row[][] = [[]];
  for (const { heading, blocks } of sections) {
    let continued = false;
    let pendingHeading = true;
    const queue = [...blocks];
    for (let block = queue.shift(); block; block = queue.shift()) {
      const column = columns[columns.length - 1];
      const lead = pendingHeading
        ? [...sectionGap(column), ...heading(continued)]
        : [];
      const room = columnHeight - heightOf([...column, ...lead]);
      if (heightOf(block) > room && column.length > 0) {
        columns.push([]);
        pendingHeading = true;
        queue.unshift(block);
        continue;
      }

      // 一整欄也放不下的品項逐行接到下一欄；每欄至少放一行，才不會無限換欄
      let fitting = 1;
      while (
        fitting < block.length &&
        heightOf(block.slice(0, fitting + 1)) <= room
      )
        fitting += 1;
      column.push(...lead, ...block.slice(0, fitting));
      continued = true;
      pendingHeading = fitting < block.length;
      if (pendingHeading) {
        columns.push([]);
        const [next, ...rest] = block.slice(fitting);
        queue.unshift([{ ...next, gap: ITEM_GAP }, ...rest]);
      }
    }
  }
  return columns;
};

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

// 內容太長時先縮小字級，最小 12px（9pt）還放不下才請店家縮短
const DINING_RULES_SCALES = [1, 0.95, 0.9, 0.85, 0.8];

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
    const legalOptionNames = new Map(
      (legalMenu?.sections ?? []).flatMap(({ menuItems }) =>
        menuItems.flatMap(({ comboGroups, modifierGroups }) => [
          ...modifierGroups.flatMap(({ modifiers }) =>
            modifiers.map(({ displayName, id }) => [id, displayName] as const),
          ),
          ...comboGroups.flatMap((group) =>
            group.menuItems.map(({ id, name }) => [id, name] as const),
          ),
        ]),
      ),
    );

    return this.render(store.name, menu, lang, legalOptionNames);
  }

  async diningRules(organizationId: string, lang: Language): Promise<Buffer> {
    const [storeMenu, store] = await Promise.all([
      this.db.query.menu.findFirst({
        columns: {
          description: true,
          extraDiningRules: true,
          name: true,
          organizationId: true,
        },
        where: eq(menuTable.organizationId, organizationId),
      }),
      this.db.query.organization.findFirst({
        columns: { name: true },
        where: eq(organization.id, organizationId),
      }),
    ]);
    if (!storeMenu || !store) throw notFoundError('menuNotFound');

    const notice = await findStoreDiningRules(this.db, storeMenu);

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

    const drawBody = (scale: number, draw: boolean) => {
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
          y += NOTE_GAP * scale;
          continue;
        }
        if (index === 0 && line.startsWith('#'))
          style(BOLD, px(16) * scale, BLUE_GREY);
        else if (line.startsWith('【')) style(BOLD, px(17) * scale, BLUE_GREY);
        else style(REGULAR, px(15) * scale, INK);
        paragraph(line, { width });
        y += mm(1) * scale;
      }

      return y;
    };

    const scale = DINING_RULES_SCALES.find(
      (candidate) => drawBody(candidate, false) <= bottom,
    );
    if (!scale) throw badRequestError('diningRulesPdfTooLong');
    drawBody(scale, true);

    doc.end();

    return output;
  }

  private render(
    storeName: string,
    menu: OrderMenuResponseDto,
    lang: Language,
    legalOptionNames: Map<string, string>,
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

    const chiliWidth = (count: number, size: number) =>
      count > 0 ? count * size * CHILI_ASPECT + (count - 1) * CHILI_GAP : 0;
    const drawChilies = (
      count: number,
      x: number,
      top: number,
      size: number,
    ) => {
      for (let index = 0; index < count; index++) {
        doc
          .save()
          .translate(x + index * (size * CHILI_ASPECT + CHILI_GAP), top)
          .scale(size / 16)
          .translate(-1, 0)
          .path(CHILI_POD)
          .fill(INK)
          .path(CHILI_CALYX)
          .fill(INK)
          .path(CHILI_STEM)
          .lineWidth(1.4)
          .lineCap('round')
          .stroke(INK)
          .restore();
      }
    };
    const fixedChilies = (item: Item) =>
      item.fixedSpiceLevel ? CHILI_COUNT[item.fixedSpiceLevel] : 0;

    const currencyName =
      new Intl.DisplayNames([lang], { type: 'currency' }).of(menu.currency) ??
      menu.currency;
    const footerStyle = () => style(REGULAR, px(11), MUTED);
    footerStyle();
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

    // 固定辣度的圖例只列菜單上用到的等級
    const legendLevels = [
      ...new Set(
        menu.sections
          .flatMap(({ menuItems }) => menuItems)
          .map(({ fixedSpiceLevel }) => fixedSpiceLevel)
          .filter(
            (level): level is SpiceLevel =>
              level !== null && CHILI_COUNT[level] > 0,
          ),
      ),
    ].sort((a, b) => CHILI_COUNT[a] - CHILI_COUNT[b]);
    let legendY = footerY;
    let drawLegend = () => {};
    if (legendLevels.length > 0) {
      const legendSize = px(11);
      const chiliSize = legendSize * 0.85;
      const legendTitle = layout(t('spiceLegend'), { width });
      // 標題與每個等級各為一段，放不下就換行，不拆開同一段
      const pieces = [
        { count: 0, text: legendTitle },
        ...legendLevels.map((level) => ({
          count: CHILI_COUNT[level],
          text: layout(t(`spiceLevel.${level}`), { width }),
        })),
      ].map(({ count, text }) => {
        const iconWidth = count > 0 ? chiliWidth(count, chiliSize) + mm(1) : 0;
        return {
          count,
          text,
          iconWidth,
          width: iconWidth + Math.max(...text.lines.map((line) => line.width)),
          height: text.height,
        };
      });
      const rows: (typeof pieces)[] = [];
      let rowWidth = 0;
      for (const piece of pieces) {
        const gap = rowWidth > 0 ? mm(3) : 0;
        if (rows.length === 0 || rowWidth + gap + piece.width > width) {
          rows.push([piece]);
          rowWidth = piece.width;
        } else {
          rows.at(-1)?.push(piece);
          rowWidth += gap + piece.width;
        }
      }
      const rowHeights = rows.map((row) =>
        Math.max(...row.map(({ height }) => height)),
      );
      legendY =
        footerY - mm(2) - rowHeights.reduce((sum, height) => sum + height, 0);
      drawLegend = () => {
        let rowTop = legendY;
        rows.forEach((row, index) => {
          let x = MARGIN_X;
          for (const piece of row) {
            drawChilies(
              piece.count,
              x,
              rowTop + (rowHeights[index] - chiliSize) / 2,
              chiliSize,
            );
            footerStyle();
            drawLines(piece.text.lines, x + piece.iconWidth, rowTop, { width });
            x += piece.width + mm(3);
          }
          rowTop += rowHeights[index];
        });
      };
    }
    const drawFrame = () => {
      drawLegend();
      footerStyle();
      drawLines(currencyNote.lines, MARGIN_X, footerY, { width });
      drawLines(
        allergenNote.lines,
        MARGIN_X + currencyWidth + COLUMN_GAP,
        footerY,
        allergenNoteStyle,
      );
      return drawStoreHeader(doc, fontText, storeName, width);
    };

    const columnWidth = (width - COLUMN_GAP) / 2;
    const columnTop = drawFrame() + BLOCK_GAP;
    const columnHeight = legendY - BLOCK_GAP - columnTop;

    const textRows = (
      text: string,
      gap: number,
      applyStyle: () => void,
      textStyle: TextStyle = { width: columnWidth },
    ): Row[] => {
      applyStyle();
      return layout(text, textStyle).lines.map((line, index) => ({
        gap: index === 0 ? gap : 0,
        height: line.height,
        draw: (x, top) => {
          applyStyle();
          drawLines([line], x, top, textStyle);
        },
      }));
    };
    const noteStyle = () => style(REGULAR, px(12.5), MUTED);
    const legalStyle = () => style(REGULAR, LEGAL_NOTE_SIZE, INK);
    const itemStyle = () => style(REGULAR, px(16), INK);

    const notesOf = (item: Item) => {
      const addOnItems = [
        ...new Map(
          item.addOns
            .flatMap(({ menuItems }) => menuItems)
            .map((addOn) => [addOn.id, addOn]),
        ).values(),
      ];
      return [
        ...item.comboGroups
          .filter(({ menuItems }) => menuItems.length > 0)
          .map((group) =>
            option(
              group.displayName,
              group.menuItems.map(({ name, surcharge }) =>
                withSurcharge(
                  name,
                  (Number(surcharge) - cheapestOf(group)).toFixed(2),
                ),
              ),
            ),
          ),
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
                  withSurcharge(
                    addOn.name,
                    addOn.addOnPrice ?? addOn.offers[0]?.price ?? null,
                  ),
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
      const optionSources = [
        ...item.modifierGroups
          .flatMap(({ modifiers }) => modifiers)
          .filter(isListedOn(item))
          .filter(({ labels }) => labels.derivable)
          .map(({ displayName, id, labels }) => ({
            id,
            labels,
            name: displayName,
          })),
        ...item.comboGroups.flatMap(({ menuItems }) => menuItems),
      ].map(({ id, labels, name }) => ({
        labels,
        name: language === lang ? name : (legalOptionNames.get(id) ?? name),
      }));
      // 套餐本身沒有食譜時，標示由選到的品項決定
      const hasOwnLabels =
        item.comboGroups.length === 0 || item.labels.derivable;
      // 品項本身的標示照列，選項才有的部分加註選項名稱
      const describe = <T extends string>(
        pick: (labels: Item['labels']) => T[],
        format: (value: T) => string,
      ) => {
        const baseValues = hasOwnLabels ? pick(item.labels) : [];
        const namesOf = new Map<string, Set<string>>();
        for (const { labels, name } of optionSources) {
          const extra = pick(labels).filter(
            (value) => !baseValues.includes(value),
          );
          if (!extra.length) continue;
          const values = list(extra.map(format));
          namesOf.set(values, (namesOf.get(values) ?? new Set()).add(name));
        }
        return [
          ...(baseValues.length ? [list(baseValues.map(format))] : []),
          ...[...namesOf].map(([values, names]) =>
            tl('withOption', { values, name: list([...names]) }),
          ),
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
      const incomplete = describe(
        (labels) => (labels.complete ? [] : ['incomplete']),
        () => tl('incomplete'),
      );
      const { vegetarianCategory } = item.labels;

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
          ...(incomplete ? [incomplete] : []),
        ].join(tl('labelSeparator')),
      };
    };

    const layoutSection = (section: Section): SectionLayout => {
      const heading = (continued: boolean): Row[] => [
        ...textRows(
          continued ? t('continued', { name: section.name }) : section.name,
          0,
          () => style(BOLD, px(15), BLUE_GREY),
          { width: columnWidth, characterSpacing: px(15) * 0.3 },
        ),
        {
          gap: mm(2),
          height: px(1),
          draw: (x, top) => {
            doc
              .strokeColor(BLUE_GREY)
              .lineWidth(px(1))
              .moveTo(x, top)
              .lineTo(x + columnWidth, top)
              .stroke();
          },
        },
        ...(section.description && !continued
          ? textRows(section.description, ITEM_GAP, noteStyle)
          : []),
      ];

      const itemNotes = section.menuItems.map((item) => [
        ...new Set(notesOf(item)),
      ]);
      const sharedNotes =
        itemNotes.length > 1
          ? itemNotes[0].filter((note) =>
              itemNotes.every((notes) => notes.includes(note)),
            )
          : [];

      const blocks = section.menuItems.map((item, index): Row[] => {
        const listPrice = item.offers[0]?.price;
        const startingPrice = price.format(
          Number(listPrice) + (cheapestComboSurcharge(item.comboGroups) ?? 0),
        );
        const priceText = !listPrice
          ? ''
          : isPriceVariable(item)
            ? t('priceFrom', { price: startingPrice })
            : startingPrice;
        itemStyle();
        const priceStyle: TextStyle = { width: columnWidth, align: 'right' };
        const priceLayout = layout(priceText, priceStyle);
        const chilies = fixedChilies(item);
        const chiliSize = px(16) * 0.8;
        const chiliSpace =
          chilies > 0 ? chiliWidth(chilies, chiliSize) + mm(1.5) : 0;
        const name = layout(item.name, {
          width:
            columnWidth -
            (priceLayout.lines[0]?.width ?? 0) -
            mm(4) -
            chiliSpace,
        });
        const notes = itemNotes[index].filter(
          (note) => !sharedNotes.includes(note),
        );
        const labels = labelsOf(item, lang);
        const legalLabels =
          lang === LEGAL_LANGUAGE
            ? labels.legal
            : labelsOf(item, LEGAL_LANGUAGE).legal;

        return [
          {
            gap: ITEM_GAP,
            height: Math.max(priceLayout.height, name.height),
            draw: (x, top) => {
              itemStyle();
              drawLines(priceLayout.lines, x, top, priceStyle);
              drawLines(name.lines, x, top, { width: columnWidth });
              const lastLine = name.lines.at(-1);
              if (chilies > 0 && lastLine) {
                const lastTop = top + name.height - lastLine.height;
                drawChilies(
                  chilies,
                  x + lastLine.width + mm(1.5),
                  lastTop + (lastLine.height - chiliSize) / 2,
                  chiliSize,
                );
              }
            },
          },
          ...[
            item.description,
            notes.join('\n'),
            labels.voluntary,
            ...(lang === LEGAL_LANGUAGE ? [] : labels.legal),
          ].flatMap((text) => (text ? textRows(text, mm(1), noteStyle) : [])),
          ...legalLabels.flatMap((text) => textRows(text, mm(1), legalStyle)),
        ];
      });

      return {
        heading,
        blocks:
          sharedNotes.length > 0
            ? [...blocks, textRows(sharedNotes.join('\n'), NOTE_GAP, noteStyle)]
            : blocks,
      };
    };

    const sections = menu.sections.map(layoutSection);
    const [split, tallest] = sections.reduce<[number, number]>(
      (best, _, index) => {
        const height = Math.max(
          heightOf(stackOf(sections.slice(0, index))),
          heightOf(stackOf(sections.slice(index))),
        );
        return height < best[1] ? [index, height] : best;
      },
      [sections.length, heightOf(stackOf(sections))],
    );
    const columns =
      tallest > columnHeight
        ? flowColumns(sections, columnHeight)
        : [stackOf(sections.slice(0, split)), stackOf(sections.slice(split))];

    const pageCount = Math.ceil(columns.length / 2);
    for (let page = 0; page < pageCount; page += 1) {
      if (page > 0) {
        doc.addPage();
        drawFrame();
      }
      if (pageCount > 1) {
        footerStyle();
        const pageNumberStyle: TextStyle = { width, align: 'center' };
        drawLines(
          layout(`${page + 1} / ${pageCount}`, pageNumberStyle).lines,
          MARGIN_X,
          pageHeight - PAGE_NUMBER_Y,
          pageNumberStyle,
        );
      }
      for (const [index, column] of columns
        .slice(page * 2, page * 2 + 2)
        .entries()) {
        const x = MARGIN_X + index * (columnWidth + COLUMN_GAP);
        let top = columnTop;
        for (const { gap, height, draw } of column) {
          draw(x, top + gap);
          top += gap + height;
        }
      }
    }

    doc.end();

    return output;
  }
}
