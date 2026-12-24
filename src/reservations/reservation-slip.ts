import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import { BOLD } from '../menus/menu-pdf-layout.js';
import {
  type Block,
  createSlipText,
  drawBlock,
  drawLogo,
  HEADER_X,
  SLIP_DOTS,
  toSlip,
} from '../printers/card-slip.js';
import {
  createBitmap,
  DOTS_PER_MM,
  IMAGE_DOTS,
  invertRect,
} from '../printers/receipt-image.js';

export interface ReservationSlip {
  maskedName: string | null;
  partySize: number;
  tableNumbers: number[];
  time: string;
}

// 反白的標題讓店員一眼分得出這張不是發票
const TITLE = '預約席 RESERVED';
const TITLE_SIZE = 44;
const TITLE_PADDING = DOTS_PER_MM;
const STORE_MAX_HEIGHT = 200;

const TABLE_SIZES = [120, 88, 64, 48];
const TIME_SIZE = 96;
const GUEST_SIZE = 40;

class UnsupportedCharacterError extends Error {}

export const createReservationSlips = (storeName: string) => {
  const blockOf = createSlipText(
    storeName,
    DEFAULT_LANGUAGE,
    (text) => new UnsupportedCharacterError(text),
  );
  const centered = (text: string, size: number) =>
    blockOf(text, BOLD, size, IMAGE_DOTS);

  const tablesBlock = (tableNumbers: number[]): Block => {
    const blocks = TABLE_SIZES.map((size) =>
      centered(`${tableNumbers.join('＋')} 桌`, size),
    );

    return blocks.find(({ lines }) => lines.length === 1) ?? blocks.at(-1)!;
  };

  // 店名有字型印不出來的字、或長到擠掉其他內容時省略，桌號和時間一定要印出來
  const storeBlock = (): Block | null => {
    try {
      const block = blockOf(storeName, BOLD, 26, IMAGE_DOTS - HEADER_X);

      return block.height <= STORE_MAX_HEIGHT ? block : null;
    } catch (error) {
      if (!(error instanceof UnsupportedCharacterError)) throw error;

      return null;
    }
  };

  // 姓名有字型印不出來的字時只印人數，不能讓整張小單印不出來
  const guestBlock = (partySize: number, maskedName: string | null): Block => {
    const guests = `${partySize} 位`;
    try {
      return centered(
        [guests, maskedName].filter(Boolean).join('　'),
        GUEST_SIZE,
      );
    } catch (error) {
      if (!(error instanceof UnsupportedCharacterError)) throw error;

      return centered(guests, GUEST_SIZE);
    }
  };

  return ({
    maskedName,
    partySize,
    tableNumbers,
    time,
  }: ReservationSlip): string => {
    const bitmap = createBitmap(IMAGE_DOTS, SLIP_DOTS);

    const logoBottom = drawLogo(bitmap);
    const store = storeBlock();
    if (store)
      drawBlock(
        bitmap,
        store,
        HEADER_X,
        Math.max(0, Math.round((logoBottom - store.height) / 2)),
      );

    const title = centered(TITLE, TITLE_SIZE);
    const titleTop = Math.ceil(Math.max(logoBottom, store?.height ?? 0));
    const titleHeight = Math.ceil(title.height) + TITLE_PADDING * 2;
    drawBlock(bitmap, title, 0, titleTop + TITLE_PADDING, IMAGE_DOTS);
    invertRect(bitmap, 0, titleTop, IMAGE_DOTS, titleHeight);

    const blocks = [
      tablesBlock(tableNumbers),
      centered(time, TIME_SIZE),
      guestBlock(partySize, maskedName),
    ];
    const top = titleTop + titleHeight;
    const gap =
      (SLIP_DOTS - top - blocks.reduce((sum, { height }) => sum + height, 0)) /
      (blocks.length + 1);
    let y = top + gap;
    for (const block of blocks) {
      drawBlock(bitmap, block, 0, y, IMAGE_DOTS);
      y += block.height + gap;
    }

    return toSlip(bitmap);
  };
};
