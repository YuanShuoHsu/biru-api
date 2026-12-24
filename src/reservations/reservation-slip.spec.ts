import { createReservationSlips } from './reservation-slip.js';

const slip = {
  maskedName: '王＊＊',
  partySize: 4,
  tableNumbers: [12],
  time: '18:30',
};

const imageOf = (receipt: string) => {
  const [, width, height, data] =
    /<image width="(\d+)" height="(\d+)">([^<]+)<\/image>/.exec(receipt)!;
  const raster = Buffer.from(data, 'base64');
  const w = Number(width);
  const inkOf = (y: number) =>
    Array.from(
      { length: w },
      (_, x) => !!(raster[y * (w / 8) + (x >> 3)] & (0x80 >> (x & 7))),
    ).filter(Boolean).length;

  return {
    height: Number(height),
    rows: Array.from({ length: Number(height) }, (_, y) => inkOf(y)),
    width: w,
  };
};

describe('createReservationSlips', () => {
  const slipOf = createReservationSlips('碧露咖啡 大園店');

  it('和桌卡一樣是 58×90 mm，印完裁切', () => {
    const receipt = slipOf(slip);
    const { height, width } = imageOf(receipt);

    expect(width).toBe(416);
    expect(height / 8 + 9.5).toBe(90);
    expect(receipt).toContain('<cut type="feed"/>');
  });

  it('標題反白，內容不會印到紙外', () => {
    const { rows, width } = imageOf(slipOf(slip));

    expect(rows.filter((ink) => ink === width).length).toBeGreaterThan(8);
    expect(rows.slice(-8)).toEqual(Array(8).fill(0));
  });

  it('併很多張桌時縮小桌號，還是放得下', () => {
    const { rows } = imageOf(
      slipOf({ ...slip, tableNumbers: [101, 102, 103, 104, 105] }),
    );

    expect(rows.slice(-8)).toEqual(Array(8).fill(0));
  });

  it.each(['碧露☕️', '碧露咖啡'.repeat(50)])(
    '店名印不出來或太長時省略店名，其他照印（%s）',
    (storeName) => {
      const receipt = createReservationSlips(storeName)(slip);

      expect(receipt).not.toBe(slipOf(slip));
      expect(imageOf(receipt).rows.slice(-8)).toEqual(Array(8).fill(0));
    },
  );

  it('姓名有字型沒有的字時只印人數', () => {
    expect(slipOf({ ...slip, maskedName: '😀＊＊' })).toBe(
      slipOf({ ...slip, maskedName: null }),
    );
  });
});
