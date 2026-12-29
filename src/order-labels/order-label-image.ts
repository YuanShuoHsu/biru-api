import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import { BOLD, REGULAR } from '../menus/menu-pdf-layout.js';
import {
  type Block,
  createSlipText,
  drawBlock,
} from '../printers/card-slip.js';
import {
  type Bitmap,
  createBitmap,
  DOTS_PER_MM,
  invertRect,
} from '../printers/receipt-image.js';

export type LabelSize = { heightMm: number; widthMm: number };

export type LabelContent = {
  badge: string;
  details: string[];
  footer: string;
  mode: string;
  name: string;
  nickname: string;
  orderNumber: string;
  sequence: string;
};

const MARGIN_MM = 1.5;
const GAP_MM = 3;

// 上邊界最小 3mm；下邊界不到標籤加間距的 6% 會跳過下一張
// https://www.starasia.com.hk/Download/Manual/mc-label2_spc_en.pdf
// https://star-m.jp/products/s_print/oml/mclabel2/manual/en/troubleshooting/faq.htm
const TOP_MARGIN_MM = 3;
const BOTTOM_MARGIN_RATIO = 0.06;

const BODY_SCALES = [1, 0.9, 0.8];

class UnsupportedCharacterError extends Error {}

type SlipText = ReturnType<typeof createSlipText>;
let slipText: SlipText | undefined;

const textBlockOf: SlipText = (text, weight, size, width) => {
  slipText ??= createSlipText(
    'label',
    DEFAULT_LANGUAGE,
    (characters) => new UnsupportedCharacterError(characters),
  );

  try {
    return slipText(text, weight, size, width);
  } catch (error) {
    if (!(error instanceof UnsupportedCharacterError)) throw error;

    // 暱稱可以有表情符號，不能因為一個字印不出來就少一張杯貼
    const unsupported = new Set(error.message.split(' '));
    return slipText(
      Array.from(text, (char) => (unsupported.has(char) ? '?' : char)).join(''),
      weight,
      size,
      width,
    );
  }
};

const printableRowsOf = (heightMm: number, dotsPerMm: number) => ({
  bottom: Math.floor(
    (heightMm - (heightMm + GAP_MM) * BOTTOM_MARGIN_RATIO) * dotsPerMm,
  ),
  top: Math.ceil(TOP_MARGIN_MM * dotsPerMm),
});

const heightOf = (blocks: Block[]) =>
  blocks.reduce((sum, { height }) => sum + height, 0);

export const drawOrderLabel = (
  content: LabelContent,
  { heightMm, widthMm }: LabelSize,
  dotsPerMm: number = DOTS_PER_MM,
): Bitmap => {
  const scaled = (dots: number) => (dots * dotsPerMm) / DOTS_PER_MM;
  const blockOf: SlipText = (text, weight, size, blockWidth) =>
    textBlockOf(text, weight, scaled(size), blockWidth);
  const margin = Math.round(MARGIN_MM * dotsPerMm);
  const columnGap = Math.round(dotsPerMm);
  const badgePadding = Math.round(scaled(4));

  const bitmap = createBitmap(
    Math.floor(widthMm * dotsPerMm),
    Math.floor(heightMm * dotsPerMm),
  );
  const { bottom, top: firstRow } = printableRowsOf(heightMm, dotsPerMm);
  const width = bitmap.width - margin * 2;

  const sequence = blockOf(content.sequence, BOLD, 28, width);
  const sequenceWidth = sequence.lines[0]?.width ?? 0;
  const orderNumber = blockOf(
    content.orderNumber,
    BOLD,
    40,
    width - sequenceWidth - columnGap,
  );
  drawBlock(bitmap, orderNumber, margin, firstRow);
  drawBlock(
    bitmap,
    sequence,
    bitmap.width - margin - sequenceWidth,
    firstRow + (orderNumber.height - sequence.height) / 2,
  );
  let y = firstRow + orderNumber.height;

  const badge = blockOf(content.badge, BOLD, 20, width);
  const badgeWidth = badge.lines.length
    ? Math.ceil(badge.lines[0].width) + badgePadding * 2
    : 0;
  const mode = blockOf(
    content.mode,
    REGULAR,
    20,
    width - (badgeWidth && badgeWidth + columnGap),
  );
  drawBlock(bitmap, mode, margin, y);
  if (badgeWidth) {
    const x = Math.floor(bitmap.width - margin - badgeWidth);
    const top = Math.floor(y);
    drawBlock(bitmap, badge, x + badgePadding, y);
    invertRect(bitmap, x, top, badgeWidth, Math.floor(badge.height));
  }
  y += Math.max(mode.height, badge.height);

  const available = bottom - y;
  const bodyOf = (scale: number, details: string[], notes: string[]) => [
    blockOf(content.name, BOLD, 26 * scale, width),
    blockOf(details.join(' / '), REGULAR, 22 * scale, width),
    blockOf(notes.filter(Boolean).join('\n'), REGULAR, 16, width),
  ];
  const { details, footer, nickname } = content;
  const smallest = BODY_SCALES[BODY_SCALES.length - 1];
  // 放不下時先縮字，再省略下單時間與暱稱；客製放不下要印出「…」，店員才知道要看畫面
  const layouts = [
    ...BODY_SCALES.map(
      (scale) => () => bodyOf(scale, details, [nickname, footer]),
    ),
    () => bodyOf(smallest, details, [nickname]),
    () => bodyOf(smallest, details, []),
    ...details.map(
      (_, index) => () =>
        bodyOf(smallest, [...details.slice(0, -1 - index), '…'], []),
    ),
  ];

  let body: Block[] = [];
  for (const layout of layouts) {
    body = layout();
    if (heightOf(body) <= available) break;
  }
  for (const block of body) {
    drawBlock(bitmap, block, margin, y);
    y += block.height;
  }

  return bitmap;
};

/** 只留可列印的部分：標籤機會自己留上下邊界，整張送去會印到下一張 */
export const cropToPrintable = (
  bitmap: Bitmap,
  { heightMm }: LabelSize,
  dotsPerMm: number,
): Bitmap => {
  const { bottom, top } = printableRowsOf(heightMm, dotsPerMm);

  return {
    height: bottom - top,
    pixels: bitmap.pixels.slice(top, bottom),
    width: bitmap.width,
  };
};
