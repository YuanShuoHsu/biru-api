import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateOrderRefundDto } from './order-refund.dto.js';

const errorsOf = async (reasonCode: string) =>
  (await validate(plainToInstance(CreateOrderRefundDto, { reasonCode }))).map(
    ({ property }) => property,
  );

describe('CreateOrderRefundDto', () => {
  it('店員可選的退款原因', async () => {
    expect(await errorsOf('wrongItem')).toEqual([]);
  });

  it.each(['customerSelfCancelled', 'storeClosed'])(
    '%s 只由系統使用，店員不能手動選',
    async (reasonCode) => {
      expect(await errorsOf(reasonCode)).toEqual(['reasonCode']);
    },
  );
});
