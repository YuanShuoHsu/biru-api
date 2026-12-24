import QRCode from 'qrcode';

import type { Language } from '../db/schema/enums.js';
import { BOLD, REGULAR } from '../menus/menu-pdf-layout.js';
import {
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
  drawQrModules,
  IMAGE_DOTS,
} from '../printers/receipt-image.js';

import { badRequestError } from './order-errors.js';
import type { QrCard } from './qr-cards.service.js';

const LINE_GAP = 6;
const BOTTOM_MARGIN = DOTS_PER_MM;
const QR_MIN_SCALE = 4;
// https://github.com/soldair/node-qrcode/blob/v1.5.4/README.md#margin
const QR_QUIET_MODULES = 4;

export const createQrCardSlips = (storeName: string, lang: Language) => {
  const blockOf = createSlipText(storeName, lang, (text) =>
    badRequestError('qrCardPdfUnsupportedCharacter', { text }),
  );

  const slipOf = ({
    instruction,
    subtitle = '',
    title,
    url,
    wifi = [],
  }: QrCard): string => {
    const bitmap = createBitmap(IMAGE_DOTS, SLIP_DOTS);

    const logoBottom = drawLogo(bitmap);
    const headerWidth = IMAGE_DOTS - HEADER_X;
    const header = [
      blockOf(storeName, BOLD, 22, headerWidth),
      blockOf(title, BOLD, subtitle ? 30 : 40, headerWidth),
      blockOf(subtitle, BOLD, 40, headerWidth),
    ];
    const headerHeight = header.reduce((sum, { height }) => sum + height, 0);
    let y = Math.max(0, Math.round((logoBottom - headerHeight) / 2));
    for (const block of header) {
      drawBlock(bitmap, block, HEADER_X, y);
      y += block.height;
    }

    const footer = [
      blockOf(instruction, BOLD, 24, IMAGE_DOTS),
      blockOf(wifi.join('\n'), REGULAR, 22, IMAGE_DOTS),
    ].filter(({ height }) => height > 0);
    const footerHeight = footer.reduce(
      (sum, { height }) => sum + height,
      LINE_GAP * (footer.length - 1),
    );

    const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
    const top = Math.max(logoBottom, Math.ceil(y));
    const available = Math.floor(
      SLIP_DOTS - BOTTOM_MARGIN - footerHeight - top,
    );
    const sizeInModules = modules.size + QR_QUIET_MODULES * 2;
    const scale = Math.floor(Math.min(IMAGE_DOTS, available) / sizeInModules);
    if (scale < QR_MIN_SCALE) throw badRequestError('qrCardPdfTooLong');

    const quietDots = QR_QUIET_MODULES * scale;
    const qrDots = modules.size * scale;
    const qrTop =
      top + Math.floor((available - sizeInModules * scale) / 2) + quietDots;
    drawQrModules(
      bitmap,
      modules,
      Math.floor((IMAGE_DOTS - qrDots) / 2),
      qrTop,
      scale,
    );

    let footerY = qrTop + qrDots + quietDots;
    for (const block of footer) {
      drawBlock(bitmap, block, 0, footerY, IMAGE_DOTS);
      footerY += block.height + LINE_GAP;
    }

    return toSlip(bitmap);
  };

  return slipOf;
};
