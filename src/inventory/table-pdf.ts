import type { HttpException } from '@nestjs/common';

import type { Language } from '../db/schema/enums.js';
import {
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

export const MARGIN_X = mm(20);
const MARGIN_Y = mm(16);
const CELL_GAP = mm(4);
export const ROW_GAP = mm(2.5);

export const createTablePdf = ({
  headers,
  lang,
  numberColumnWidths,
  title,
  unsupportedCharacterError,
}: {
  headers: string[];
  lang: Language;
  numberColumnWidths: number[];
  title: string;
  unsupportedCharacterError: (text: string) => HttpException;
}) => {
  const { doc, output } = createPdfDocument('A4', title, lang);
  const { width: pageWidth, height: pageHeight } = doc.page;
  const width = pageWidth - MARGIN_X * 2;
  const { style, layout, draw } = createFontText(
    doc,
    lang,
    unsupportedCharacterError,
  );

  const cursor = { y: MARGIN_Y };
  const newPage = () => {
    doc.addPage();
    cursor.y = MARGIN_Y;
  };

  const ensure = (height: number, onNewPage?: () => void) => {
    if (cursor.y + height <= pageHeight - MARGIN_Y) return;
    newPage();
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
    draw(lines, MARGIN_X, cursor.y, textStyle);
    cursor.y += height;
  };

  const rule = () => {
    cursor.y += ROW_GAP;
    doc
      .strokeColor(MUTED)
      .lineWidth(px(0.75))
      .moveTo(MARGIN_X, cursor.y)
      .lineTo(MARGIN_X + width, cursor.y)
      .stroke();
    cursor.y += ROW_GAP;
  };
  const tableOf = (headers: string[], numberColumnWidths: number[]) => {
    const widths = [
      width -
        numberColumnWidths.reduce((sum, column) => sum + column, 0) -
        CELL_GAP * numberColumnWidths.length,
      ...numberColumnWidths,
    ];
    const xs = widths.map((_, index) =>
      widths
        .slice(0, index)
        .reduce((x, column) => x + column + CELL_GAP, MARGIN_X),
    );
    const row = (
      cells: string[],
      weight: string,
      color: Cmyk,
      minHeight = 0,
    ) => {
      style(weight, px(12), color);
      const laid = cells.map((text, index) =>
        layout(text, { width: widths[index] }),
      );
      const height = Math.max(minHeight, ...laid.map((cell) => cell.height));
      const drawRow = () => {
        style(weight, px(12), color);
        laid.forEach((cell, index) =>
          draw(cell.lines, xs[index], cursor.y, {
            width: widths[index],
            align: index === 0 ? 'left' : 'right',
          }),
        );
        cursor.y += height;
      };
      return { height, drawRow };
    };
    const header = () => {
      row(headers, BOLD, MUTED).drawRow();
      rule();
    };
    const tableRow = (cells: string[], minHeight?: number) => {
      const { height, drawRow } = row(cells, REGULAR, INK, minHeight);
      ensure(height, header);
      drawRow();
      cursor.y += ROW_GAP;
    };

    return { header, tableRow };
  };

  return {
    cursor,
    doc,
    draw,
    ensure,
    layout,
    newPage,
    output,
    paragraph,
    rule,
    style,
    tableOf,
    width,
    ...tableOf(headers, numberColumnWidths),
  };
};
