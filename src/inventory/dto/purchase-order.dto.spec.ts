import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdatePurchaseOrderDto } from './purchase-order.dto.js';

const errorsOf = async (body: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdatePurchaseOrderDto, body))).map(
    ({ property }) => property,
  );

describe('UpdatePurchaseOrderDto', () => {
  it('expectedUpdatedAt 可以省略，帶的話要是 RFC 3339 時間', async () => {
    expect(await errorsOf({ note: '週五前送達' })).toEqual([]);
    expect(
      await errorsOf({ expectedUpdatedAt: '2026-12-13T06:22:52.123Z' }),
    ).toEqual([]);
    expect(await errorsOf({ expectedUpdatedAt: '2026-12-13' })).toEqual([
      'expectedUpdatedAt',
    ]);
  });

  it('expectedUpdatedAt 不接受 null', async () => {
    expect(await errorsOf({ expectedUpdatedAt: null })).toEqual([
      'expectedUpdatedAt',
    ]);
  });
});
