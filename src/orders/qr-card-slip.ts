import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PathCommand } from 'fontkit';
import QRCode from 'qrcode';

import type { Language } from '../db/schema/enums.js';
import {
  BOLD,
  createFontText,
  createPdfDocument,
  INK,
  type Line,
  loadFont,
  REGULAR,
} from '../menus/menu-pdf-layout.js';
import {
  type Bitmap,
  createBitmap,
  DOTS_PER_MM,
  drawQrModules,
  fillPath,
  IMAGE_DOTS,
  toImageElement,
} from '../printers/receipt-image.js';

import { badRequestError } from './order-errors.js';
import type { QrCard } from './qr-cards.service.js';

// 裁切後印表機會留預設 9.5mm 的上邊界，加上點陣圖才是立牌的 90mm
// https://files.support.epson.com/pdf/pos/bulk/tm-m30iii_trg_en_revi.pdf
const SLIP_DOTS = (90 - 9.5) * DOTS_PER_MM;

// 單色版最小寬 15mm，四周留白為寬度的十分之一
// https://github.com/YuanShuoHsu/biru-admin/blob/develop/docs/brand/README.md#使用規範
const LOGO_WIDTH = 15 * DOTS_PER_MM;
const LOGO_CLEARANCE = LOGO_WIDTH / 10;
const HEADER_X = LOGO_CLEARANCE * 3 + LOGO_WIDTH;

const LINE_GAP = 6;
const BOTTOM_MARGIN = DOTS_PER_MM;
const QR_MIN_SCALE = 4;
// https://github.com/soldair/node-qrcode/blob/v1.5.4/README.md#margin
const QR_QUIET_MODULES = 4;

type Logo = { commands: PathCommand[]; height: number; width: number };

let logo: Logo | undefined;
const loadLogo = (): Logo => {
  if (logo) return logo;

  const svg = readFileSync(
    join(process.cwd(), 'assets', 'brand', 'logo-mono-black.svg'),
    'utf8',
  );
  const [, width, height] = /viewBox="0 0 (\d+) (\d+)"/.exec(svg) ?? [];
  const [, path = ''] = /\sd="([^"]*)"/.exec(svg) ?? [];
  const commandOf = {
    C: 'bezierCurveTo',
    L: 'lineTo',
    M: 'moveTo',
    Z: 'closePath',
  } as const;

  logo = {
    commands: Array.from(
      path.matchAll(/([CLMZ])([^CLMZ]*)/g),
      ([, letter, args]) => ({
        args: args.match(/-?[\d.]+/g)?.map(Number) ?? [],
        command: commandOf[letter as keyof typeof commandOf],
      }),
    ),
    height: Number(height),
    width: Number(width),
  };

  return logo;
};

const drawLogo = (bitmap: Bitmap): number => {
  const { commands, height, width } = loadLogo();
  const scale = LOGO_WIDTH / width;
  fillPath(bitmap, commands, (x, y) => [
    LOGO_CLEARANCE + x * scale,
    LOGO_CLEARANCE + y * scale,
  ]);

  return LOGO_CLEARANCE * 2 + Math.ceil(height * scale);
};

type Block = { height: number; lines: Line[]; size: number };

const drawBlock = (
  bitmap: Bitmap,
  { lines, size }: Block,
  x: number,
  top: number,
  centeredIn?: number,
) => {
  let y = top;

  for (const { height, runs, width } of lines) {
    let cursor = centeredIn === undefined ? x : x + (centeredIn - width) / 2;

    for (const run of runs) {
      const { glyphs: font } = loadFont(run.font);
      const scale = size / font.unitsPerEm;
      const baseline = y + font.ascent * scale;
      const { glyphs, positions } = font.layout(run.text);

      glyphs.forEach(({ path }, index) => {
        const { xAdvance, xOffset, yOffset } = positions[index];
        fillPath(bitmap, path.commands, (glyphX, glyphY) => [
          cursor + (glyphX + xOffset) * scale,
          baseline - (glyphY + yOffset) * scale,
        ]);
        cursor += xAdvance * scale;
      });
    }

    y += height;
  }
};

export const createQrCardSlips = (storeName: string, lang: Language) => {
  const { doc } = createPdfDocument('A6', storeName, lang);
  const { layout, style } = createFontText(doc, lang, (text) =>
    badRequestError('qrCardPdfUnsupportedCharacter', { text }),
  );
  const blockOf = (
    text: string,
    weight: string,
    size: number,
    width: number,
  ): Block => {
    style(weight, size, INK);
    return { ...layout(text, { width }), size };
  };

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

    return [
      '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">',
      '<text align="center"/>',
      toImageElement(bitmap),
      '<cut type="feed"/>',
      '</epos-print>',
    ].join('');
  };

  return slipOf;
};
