import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PathCommand } from 'fontkit';

import type { Language } from '../db/schema/enums.js';
import {
  createFontText,
  createPdfDocument,
  INK,
  type Line,
  loadFont,
} from '../menus/menu-pdf-layout.js';

import {
  type Bitmap,
  DOTS_PER_MM,
  fillPath,
  toImageElement,
} from './receipt-image.js';

// 裁切後印表機會留預設 9.5mm 的上邊界，加上點陣圖才是立牌的 90mm
// https://files.support.epson.com/pdf/pos/bulk/tm-m30iii_trg_en_revi.pdf
export const SLIP_DOTS = (90 - 9.5) * DOTS_PER_MM;

// 單色版最小寬 15mm，四周留白為寬度的十分之一
// https://github.com/YuanShuoHsu/biru-admin/blob/develop/docs/brand/README.md#使用規範
const LOGO_WIDTH = 15 * DOTS_PER_MM;
const LOGO_CLEARANCE = LOGO_WIDTH / 10;
export const HEADER_X = LOGO_CLEARANCE * 3 + LOGO_WIDTH;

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

export const drawLogo = (bitmap: Bitmap): number => {
  const { commands, height, width } = loadLogo();
  const scale = LOGO_WIDTH / width;
  fillPath(bitmap, commands, (x, y) => [
    LOGO_CLEARANCE + x * scale,
    LOGO_CLEARANCE + y * scale,
  ]);

  return LOGO_CLEARANCE * 2 + Math.ceil(height * scale);
};

export type Block = { height: number; lines: Line[]; size: number };

export const drawBlock = (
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

/** 小單上的文字先排版成區塊，再用 drawBlock 畫進點陣圖 */
export const createSlipText = (
  storeName: string,
  lang: Language,
  unsupportedError: (text: string) => Error,
) => {
  const { doc } = createPdfDocument('A6', storeName, lang);
  const { layout, style } = createFontText(doc, lang, unsupportedError);

  return (text: string, weight: string, size: number, width: number): Block => {
    style(weight, size, INK);
    return { ...layout(text, { width }), size };
  };
};

export const toSlip = (bitmap: Bitmap): string =>
  [
    '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">',
    '<text align="center"/>',
    toImageElement(bitmap),
    '<cut type="feed"/>',
    '</epos-print>',
  ].join('');
