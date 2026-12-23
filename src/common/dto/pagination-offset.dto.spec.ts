import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CouponPaginationQueryDto } from '../../coupons/dto/coupon-pagination-query.dto.js';
import { CouponRecipientQueryDto } from '../../coupons/dto/coupon-recipient-query.dto.js';
import { OrderPaginationQueryDto } from '../../orders/dto/order-pagination-query.dto.js';
import { UserOrderPaginationQueryDto } from '../../orders/dto/user-order-pagination-query.dto.js';
import { PointsPaginationQueryDto } from '../../points/dto/points-pagination-query.dto.js';
import { StorePhotoPaginationQueryDto } from '../../store-photos/dto/store-photo-pagination-query.dto.js';
import { ListUsersQueryDto } from '../../users/dto/list-users-query.dto.js';

import { PaginationQueryDto } from './pagination-query.dto.js';

const offsetErrors = async (dto: new () => object, offset: string) =>
  (await validate(plainToInstance(dto, { offset })))
    .map(({ property }) => property)
    .filter((property) => property === 'offset');

describe.each([
  PaginationQueryDto,
  OrderPaginationQueryDto,
  UserOrderPaginationQueryDto,
  ListUsersQueryDto,
  CouponPaginationQueryDto,
  CouponRecipientQueryDto,
  PointsPaginationQueryDto,
  StorePhotoPaginationQueryDto,
])('%o offset', (dto) => {
  it('accepts the largest safe integer', async () => {
    expect(await offsetErrors(dto, String(Number.MAX_SAFE_INTEGER))).toEqual(
      [],
    );
  });

  it.each(['9007199254740993', '1e19'])(
    'rejects %s, past the largest safe integer',
    async (offset) => {
      expect(await offsetErrors(dto, offset)).toEqual(['offset']);
    },
  );
});
