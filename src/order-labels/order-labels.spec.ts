import type { OrderItem, OrderItemAddOnSnapshot } from '../db/schema/orders.js';

import { orderLabelsOf } from './order-labels.js';

const addOn = (overrides: Partial<OrderItemAddOnSnapshot>) =>
  ({
    menuItemId: 'a',
    menuItemName: '起司',
    modifiers: [],
    unitPrice: '20.00',
    ...overrides,
  }) as OrderItemAddOnSnapshot;

const item = (overrides: Partial<OrderItem>) =>
  ({
    addOns: null,
    createdAt: new Date('2027-01-01T00:00:00Z'),
    id: 'i1',
    menuItemName: '拿鐵',
    orderQuantity: 1,
    participantNickname: null,
    servingTemperatureLevel: 'Hot',
    ...overrides,
  }) as OrderItem;

const summaryOf = (labels: ReturnType<typeof orderLabelsOf>) =>
  labels.map(({ addOns, count, index, part, product, unit }) => [
    `${index}/${count}`,
    product.menuItemName,
    part,
    unit,
    addOns.map(({ menuItemName }) => menuItemName),
  ]);

describe('orderLabelsOf', () => {
  it('每一份各一張，照加入順序編號', () => {
    expect(
      summaryOf(
        orderLabelsOf(
          [
            item({
              createdAt: new Date('2027-01-01T00:01:00Z'),
              id: 'i0',
              menuItemName: '蛋糕',
            }),
            item({ orderQuantity: 2 }),
          ],
          [],
        ),
      ),
    ).toEqual([
      ['1/3', '拿鐵', 0, 1, []],
      ['2/3', '拿鐵', 0, 2, []],
      ['3/3', '蛋糕', 0, 1, []],
    ]);
  });

  it('加購的飲品自己一張，其他加購印在品項上', () => {
    expect(
      summaryOf(
        orderLabelsOf(
          [
            item({
              addOns: [
                addOn({}),
                addOn({
                  menuItemName: '紅茶',
                  servingTemperatureLevel: 'LessIce',
                }),
              ],
              menuItemName: '三明治',
              orderQuantity: 2,
            }),
          ],
          [],
        ),
      ),
    ).toEqual([
      ['1/4', '三明治', 0, 1, ['起司']],
      ['2/4', '紅茶', 2, 1, []],
      ['3/4', '三明治', 0, 2, ['起司']],
      ['4/4', '紅茶', 2, 2, []],
    ]);
  });

  it('選項全是飲品的套餐，本身不印', () => {
    const drink = (menuItemName: string) =>
      addOn({
        comboGroupId: menuItemName,
        menuItemName,
        servingTemperatureLevel: 'Hot',
      });

    expect(
      summaryOf(
        orderLabelsOf(
          [
            item({
              addOns: [drink('紅茶'), drink('拿鐵')],
              menuItemName: '雙人飲品',
            }),
          ],
          [],
        ),
      ),
    ).toEqual([
      ['1/2', '紅茶', 1, 1, []],
      ['2/2', '拿鐵', 2, 1, []],
    ]);
  });

  it('扣掉退款的份數，全額退款則都不印', () => {
    const items = [item({ orderQuantity: 3 })];
    const refundOne = {
      items: [
        {
          amount: '160.00',
          menuItemName: '拿鐵',
          orderItemId: 'i1',
          quantity: 1,
          unitPrice: '160.00',
        },
      ],
      scope: 'partial' as const,
    };

    expect(orderLabelsOf(items, [refundOne, refundOne])).toHaveLength(1);
    expect(orderLabelsOf(items, [{ items: null, scope: 'full' }])).toEqual([]);
  });
});
