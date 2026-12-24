import { LINE_DOTS, textDots, wrapText } from './receipt-text.js';

describe('wrapText', () => {
  it('換行時不拆開數字加單位，標點不落在行首', () => {
    const lines = wrapText(
      '奶油乳酪 300g：細砂糖 60g：全蛋 160g（約 3 顆）：動物性鮮奶油 150g：低筋麵粉 8g：鹽 0.8g：香草精 1.6g',
    );

    expect(lines).toEqual([
      '奶油乳酪 300g：細砂糖 60g：全蛋',
      '160g（約 3 顆）：動物性鮮奶油',
      '150g：低筋麵粉 8g：鹽 0.8g：香草精',
      '1.6g',
    ]);
    for (const line of lines)
      expect(textDots(line)).toBeLessThanOrEqual(LINE_DOTS);
  });

  it('放不進一行的連續英數字逐字折行', () => {
    expect(wrapText(`a${'b'.repeat(40)}`)).toEqual([
      `a${'b'.repeat(34)}`,
      'b'.repeat(6),
    ]);
  });

  it('保留空行與行首縮排', () => {
    expect(wrapText('')).toEqual(['']);
    expect(wrapText('  備註')).toEqual(['  備註']);
  });
});
