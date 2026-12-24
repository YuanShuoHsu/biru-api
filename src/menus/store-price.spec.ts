import { storePrice } from './store-price.js';

const at = new Date('2026-06-15T04:00:00Z');
const promo = (price: string) => ({
  price,
  validFrom: '2026-06-01',
  validThrough: '2026-06-30',
});

describe('storePrice', () => {
  it.each([
    ['低於建議售價的門市促銷照促銷價收', '100.00', null, '90.00'],
    ['品牌把建議售價降到門市促銷價以下時收建議售價', '80.00', null, '80.00'],
    [
      '門市促銷價高於建議售價而品牌也有促銷時收品牌促銷價',
      '80.00',
      promo('70.00'),
      '70.00',
    ],
  ])('%s', (_, suggestedPrice, brandPromo, expected) => {
    expect(
      storePrice(
        { price: null, priceSpecification: promo('90.00') },
        { priceSpecification: brandPromo, suggestedPrice },
        at,
      ),
    ).toBe(expected);
  });

  it('門市有自訂售價時，促銷價和自訂售價比', () => {
    expect(
      storePrice(
        { price: '110.00', priceSpecification: promo('90.00') },
        { priceSpecification: null, suggestedPrice: '80.00' },
        at,
      ),
    ).toBe('90.00');
  });
});
