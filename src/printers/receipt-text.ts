import { escapeXml } from './server-direct-print.js';

// 證明聯寬 5.7 公分（±3%）；TM-m30III 換 58mm 紙寬後可印 420 dots（203 dpi）
export const LINE_DOTS = 420;
const HALF_WIDTH_DOTS = 12;
const FULL_WIDTH_DOTS = 24;

export const RULE = '-'.repeat(LINE_DOTS / HALF_WIDTH_DOTS);

export const textDots = (value: string): number =>
  Array.from(value).reduce(
    (sum, char) =>
      sum +
      ((char.codePointAt(0) ?? 0) < 0x80 ? HALF_WIDTH_DOTS : FULL_WIDTH_DOTS),
    0,
  );

export const line = (value: string) => `<text>${escapeXml(value)}&#10;</text>`;

export const columns = (left: string, right: string) =>
  right
    ? `<text>${escapeXml(left)}</text><text x="${LINE_DOTS - textDots(right)}"/><text>${escapeXml(right)}&#10;</text>`
    : line(left);

export const formatAmount = (value: number) => value.toLocaleString('en-US');
