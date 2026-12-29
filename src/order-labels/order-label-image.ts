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

// 標籤邊緣印不滿，內容離邊 1.5mm
const MARGIN = 1.5 * DOTS_PER_MM;
const COLUMN_GAP = DOTS_PER_MM;
const BADGE_PADDING = 4;
const BODY_SCALES = [1, 0.9, 0.8];

class UnsupportedCharacterError extends Error {}

type SlipText = ReturnType<typeof createSlipText>;
let slipText: SlipText | undefined;

const blockOf: SlipText = (text, weight, size, width) => {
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

const heightOf = (blocks: Block[]) =>
  blocks.reduce((sum, { height }) => sum + height, 0);

export const drawOrderLabel = (
  content: LabelContent,
  { heightMm, widthMm }: LabelSize,
): Bitmap => {
  const bitmap = createBitmap(widthMm * DOTS_PER_MM, heightMm * DOTS_PER_MM);
  const width = bitmap.width - MARGIN * 2;

  const sequence = blockOf(content.sequence, BOLD, 28, width);
  const sequenceWidth = sequence.lines[0]?.width ?? 0;
  const orderNumber = blockOf(
    content.orderNumber,
    BOLD,
    40,
    width - sequenceWidth - COLUMN_GAP,
  );
  drawBlock(bitmap, orderNumber, MARGIN, 4);
  drawBlock(
    bitmap,
    sequence,
    bitmap.width - MARGIN - sequenceWidth,
    4 + (orderNumber.height - sequence.height) / 2,
  );
  let y = 4 + orderNumber.height;

  const badge = blockOf(content.badge, BOLD, 20, width);
  const badgeWidth = badge.lines.length
    ? Math.ceil(badge.lines[0].width) + BADGE_PADDING * 2
    : 0;
  const mode = blockOf(
    content.mode,
    REGULAR,
    20,
    width - (badgeWidth && badgeWidth + COLUMN_GAP),
  );
  drawBlock(bitmap, mode, MARGIN, y);
  if (badgeWidth) {
    const x = Math.floor(bitmap.width - MARGIN - badgeWidth);
    const top = Math.floor(y);
    drawBlock(bitmap, badge, x + BADGE_PADDING, y);
    invertRect(bitmap, x, top, badgeWidth, Math.floor(badge.height));
  }
  y += Math.max(mode.height, badge.height);

  const available = bitmap.height - MARGIN - y;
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
    drawBlock(bitmap, block, MARGIN, y);
    y += block.height;
  }

  return bitmap;
};
