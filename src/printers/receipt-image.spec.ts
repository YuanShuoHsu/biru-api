import { inflateSync } from 'node:zlib';

import type { PathCommand } from 'fontkit';

import {
  createBitmap,
  fillPath,
  toImageElement,
  toPng,
} from './receipt-image.js';

const square = (from: number, to: number, clockwise = true): PathCommand[] => {
  const corners = [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
  ];

  return [
    ...(clockwise ? corners : corners.toReversed()).map(
      (args, index): PathCommand => ({
        args,
        command: index ? 'lineTo' : 'moveTo',
      }),
    ),
    { args: [], command: 'closePath' },
  ];
};

const draw = (commands: PathCommand[], scale = 1) => {
  const bitmap = createBitmap(8, 8);
  fillPath(bitmap, commands, (x, y) => [x * scale, y * scale]);

  return bitmap.pixels.map((row) =>
    row.map((black) => (black ? '#' : '.')).join(''),
  );
};

describe('fillPath', () => {
  it('fills the inside, and leaves a counter drawn the other way empty', () => {
    expect(draw([...square(1, 7), ...square(3, 5, false)])).toEqual([
      '........',
      '.######.',
      '.######.',
      '.##..##.',
      '.##..##.',
      '.######.',
      '.######.',
      '........',
    ]);
  });

  it('keeps overlapping strokes drawn the same way filled', () => {
    expect(draw([...square(1, 5), ...square(3, 7)])[3]).toBe('.######.');
  });

  it('cuts off what falls outside the paper', () => {
    expect(draw(square(1, 7), 2)).toEqual([
      '........',
      '........',
      ...Array<string>(6).fill('..######'),
    ]);
  });

  it('follows curves', () => {
    const circle = draw([
      { args: [8, 4], command: 'moveTo' },
      { args: [8, 8, 4, 8], command: 'quadraticCurveTo' },
      { args: [2, 8, 0, 6, 0, 4], command: 'bezierCurveTo' },
      { args: [0, 0, 4, 0], command: 'quadraticCurveTo' },
      { args: [8, 0, 8, 4], command: 'quadraticCurveTo' },
      { args: [], command: 'closePath' },
    ]);

    expect(circle[0]).toMatch(/^\.+#+\.+$/);
    expect(circle[4]).toBe('########');
    expect(circle[7]).toMatch(/^\.+#+\.+$/);
  });
});

it('packs eight dots into a byte, leftmost first', () => {
  const bitmap = createBitmap(8, 1);
  bitmap.pixels[0][0] = true;

  expect(toImageElement(bitmap)).toBe(
    `<image width="8" height="1">${Buffer.from([0x80]).toString('base64')}</image>`,
  );
});

describe('toPng', () => {
  it('packs one bit per pixel with black as 0, behind a filter byte', () => {
    const bitmap = createBitmap(10, 2);
    bitmap.pixels[0][0] = true;
    bitmap.pixels[1][9] = true;

    const png = toPng(bitmap);
    const idat = png.indexOf('IDAT');
    const data = png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4));

    expect([...inflateSync(data)]).toEqual([
      0, 0b01111111, 0b11000000, 0, 0b11111111, 0b10000000,
    ]);
  });
});
