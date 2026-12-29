import { drawOrderLabel, type LabelContent } from './order-label-image.js';

const content: LabelContent = {
  badge: '自備杯',
  details: ['少冰', '半糖', '大杯'],
  footer: '01-01 14:05',
  mode: '外帶 14:30 取餐',
  name: '燕麥拿鐵',
  nickname: '小明',
  orderNumber: '12',
  sequence: '1/3',
};
const size = { heightMm: 30, widthMm: 40 };

const rowsOf = (overrides: Partial<LabelContent>, labelSize = size) =>
  drawOrderLabel({ ...content, ...overrides }, labelSize).pixels.map((row) =>
    Array.from(row, Number).join(''),
  );

describe('drawOrderLabel', () => {
  it('畫成指定的尺寸（203 dpi，每 mm 8 點）', () => {
    const { height, width } = drawOrderLabel(content, size);

    expect([width, height]).toEqual([320, 240]);
  });

  it('依標籤機的解析度放大', () => {
    const { height, width } = drawOrderLabel(content, size, 300 / 25.4);

    expect([width, height]).toEqual([472, 354]);
  });

  it('印不出來的字換成問號，不會少一張', () => {
    expect(rowsOf({ nickname: '小明🐻' })).toEqual(
      rowsOf({ nickname: '小明?' }),
    );
  });

  it('放不下時省略暱稱與下單時間，客製截斷並標示「…」', () => {
    const details = Array.from(
      { length: 30 },
      (_, index) => `客製選項${index}`,
    );
    const smallest = { heightMm: 25, widthMm: 30 };
    const rows = rowsOf({ details }, smallest);

    expect(rows).toEqual(
      rowsOf({ details, footer: '', nickname: '' }, smallest),
    );
    // 上邊界 3mm；下邊界 (25+3)×6%
    expect(rows.slice(0, 24).join('')).not.toContain('1');
    expect(rows.slice(-13).join('')).not.toContain('1');
  });
});
