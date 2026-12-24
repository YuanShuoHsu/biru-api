import { memberGrantCartHash } from './member-grant-cart.js';

type Cart = Parameters<typeof memberGrantCartHash>[0];

const cart = (cart: object) => memberGrantCartHash(cart as Cart);

describe('memberGrantCartHash', () => {
  const latte = { menuItemId: 'latte', quantity: 1 };

  it('欄位順序與 undefined 不影響結果', () => {
    expect(cart({ items: [latte], mode: 'dineIn' })).toBe(
      cart({
        mode: 'dineIn',
        items: [{ quantity: 1, note: undefined, menuItemId: 'latte' }],
      }),
    );
  });

  it.each([
    ['數量', { items: [{ ...latte, quantity: 2 }], mode: 'dineIn' }],
    ['餐點', { items: [latte, latte], mode: 'dineIn' }],
    ['取餐方式', { items: [latte], mode: 'pickup' }],
  ])('%s改變時結果不同', (_, changed) => {
    expect(cart(changed)).not.toBe(cart({ items: [latte], mode: 'dineIn' }));
  });
});
