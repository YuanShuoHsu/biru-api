import { crc32, deflateSync } from 'node:zlib';

import type { PathCommand } from 'fontkit';
import type { BitMatrix } from 'qrcode';

// 點陣圖寬度要是 8 的倍數
export const IMAGE_DOTS = 416;
export const DOTS_PER_MM = 8;

export type Bitmap = { height: number; pixels: boolean[][]; width: number };

type Point = [x: number, y: number];

const CURVE_SEGMENTS = 8;

export const createBitmap = (width: number, height: number): Bitmap => ({
  height,
  pixels: Array.from({ length: height }, () =>
    Array<boolean>(width).fill(false),
  ),
  width,
});

export const fillRect = (
  bitmap: Bitmap,
  x: number,
  y: number,
  width: number,
  height: number,
) => {
  for (let row = y; row < y + height; row++)
    for (let col = x; col < x + width; col++) bitmap.pixels[row][col] = true;
};

export const invertRect = (
  bitmap: Bitmap,
  x: number,
  y: number,
  width: number,
  height: number,
) => {
  for (let row = y; row < y + height; row++)
    for (let col = x; col < x + width; col++)
      bitmap.pixels[row][col] = !bitmap.pixels[row][col];
};

export const drawQrModules = (
  bitmap: Bitmap,
  modules: BitMatrix,
  x: number,
  y: number,
  scale: number,
) => {
  for (let row = 0; row < modules.size; row++)
    for (let col = 0; col < modules.size; col++)
      if (modules.get(row, col))
        fillRect(bitmap, x + col * scale, y + row * scale, scale, scale);
};

const curvePoint = (points: Point[], t: number): Point => {
  if (points.length === 1) return points[0];

  return curvePoint(
    points
      .slice(1)
      .map(([x, y], index) => [
        points[index][0] + (x - points[index][0]) * t,
        points[index][1] + (y - points[index][1]) * t,
      ]),
    t,
  );
};

const contoursOf = (
  commands: PathCommand[],
  transform: (x: number, y: number) => Point,
): Point[][] => {
  const contours: Point[][] = [];

  for (const { args, command } of commands) {
    const points = Array.from({ length: args.length / 2 }, (_, index) =>
      transform(args[index * 2], args[index * 2 + 1]),
    );

    if (command === 'moveTo') contours.push(points);
    else if (command === 'lineTo') contours.at(-1)?.push(...points);
    else if (command !== 'closePath') {
      const contour = contours.at(-1);
      const start = contour?.at(-1);
      if (!contour || !start) continue;

      for (let step = 1; step <= CURVE_SEGMENTS; step++)
        contour.push(curvePoint([start, ...points], step / CURVE_SEGMENTS));
    }
  }

  return contours;
};

/** 以 nonzero 規則填滿路徑（字型與 SVG 的預設），取每個點的中心判斷 */
export const fillPath = (
  bitmap: Bitmap,
  commands: PathCommand[],
  transform: (x: number, y: number) => Point,
) => {
  const crossings = new Map<number, { winding: number; x: number }[]>();

  for (const contour of contoursOf(commands, transform))
    contour.forEach(([x1, y1], index) => {
      const [x2, y2] = contour[(index + 1) % contour.length];
      const first = Math.max(0, Math.ceil(Math.min(y1, y2) - 0.5));
      const last = Math.min(bitmap.height, Math.ceil(Math.max(y1, y2) - 0.5));

      for (let row = first; row < last; row++) {
        const entries = crossings.get(row) ?? [];
        entries.push({
          winding: y2 > y1 ? 1 : -1,
          x: x1 + ((row + 0.5 - y1) * (x2 - x1)) / (y2 - y1),
        });
        crossings.set(row, entries);
      }
    });

  for (const [row, entries] of crossings) {
    let winding = 0;

    entries
      .toSorted((a, b) => a.x - b.x)
      .forEach((entry, index, sorted) => {
        winding += entry.winding;
        if (!winding) return;

        const start = Math.max(0, Math.ceil(entry.x - 0.5));
        const end = Math.min(
          bitmap.width,
          Math.ceil(sorted[index + 1].x - 0.5),
        );
        for (let col = start; col < end; col++) bitmap.pixels[row][col] = true;
      });
  }
};

export const toImageElement = ({ height, pixels, width }: Bitmap): string => {
  const bytesPerRow = width / 8;
  const raster = Buffer.alloc(bytesPerRow * height);

  pixels.forEach((row, y) =>
    row.forEach((black, x) => {
      if (black) raster[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
    }),
  );

  return `<image width="${width}" height="${height}">${raster.toString('base64')}</image>`;
};

const pngChunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(body));

  return Buffer.concat([length, body, checksum]);
};

/** 1-bit 灰階 PNG */
// https://www.w3.org/TR/png-3/#11IHDR
export const toPng = ({ height, pixels, width }: Bitmap): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 1;

  const bytesPerRow = Math.ceil(width / 8) + 1;
  const scanlines = Buffer.alloc(bytesPerRow * height);
  pixels.forEach((row, y) =>
    row.forEach((black, x) => {
      if (!black) scanlines[y * bytesPerRow + 1 + (x >> 3)] |= 0x80 >> (x & 7);
    }),
  );

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};
