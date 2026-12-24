import { approximatePiecesOf } from './approximate-pieces.js';

const egg = { pieceUnitText: { 'zh-TW': '顆' }, pieceWeight: '55.000' };

describe('approximatePiecesOf', () => {
  it.each([
    ['160.000', 3],
    ['82.500', 2],
    ['30.000', 1],
    ['1.000', 1],
  ])('%s 公克約 %i 顆', (requiredQuantity, count) => {
    expect(approximatePiecesOf(requiredQuantity, egg)).toEqual({
      count,
      unitText: egg.pieceUnitText,
    });
  });

  it('用量是 0 或食材沒設定每個約重時不顯示', () => {
    expect(approximatePiecesOf('0.000', egg)).toBeNull();
    expect(
      approximatePiecesOf('160.000', {
        pieceUnitText: null,
        pieceWeight: null,
      }),
    ).toBeNull();
  });
});
