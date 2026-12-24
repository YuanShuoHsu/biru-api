import { caffeineLevelOf, highestCaffeineLevel } from './caffeine-level.js';

describe('caffeineLevelOf', () => {
  it.each([
    [null, null],
    [0, null],
    [1, 'Green'],
    [100, 'Green'],
    [101, 'Yellow'],
    [200, 'Yellow'],
    [201, 'Red'],
  ])('%s 毫克為 %s', (caffeineMg, level) => {
    expect(caffeineLevelOf(caffeineMg)).toBe(level);
  });
});

describe('highestCaffeineLevel', () => {
  const facts = (cupSize: '12oz' | '16oz', caffeineMaxMg: number | null) => ({
    cupSize,
    caffeineMaxMg,
    sugarMaxG: null,
    caloriesMaxKcal: null,
  });

  it('取各杯型中最高的等級，還沒填的杯型不算', () => {
    expect(highestCaffeineLevel([facts('12oz', 150), facts('16oz', 302)])).toBe(
      'Red',
    );
    expect(highestCaffeineLevel([facts('12oz', 33), facts('16oz', null)])).toBe(
      'Green',
    );
    expect(highestCaffeineLevel([])).toBeNull();
  });
});
