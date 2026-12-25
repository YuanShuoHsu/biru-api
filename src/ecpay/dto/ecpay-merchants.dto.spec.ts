import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateEcpayMerchantDto } from './ecpay-merchants.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateEcpayMerchantDto, fields))).map(
    ({ property }) => property,
  );

const valid = {
  merchantId: '3002607',
  hashKey: 'pwFHCqoQZGmho4w6',
  hashIv: 'EkRm7iFT261dpevs',
};

describe('UpdateEcpayMerchantDto', () => {
  it('接受綠界格式的特店編號與 16 碼金鑰', async () => {
    expect(await errorsOf(valid)).toEqual([]);
    expect(await errorsOf({ ...valid, creditCheckCode: '59997889' })).toEqual(
      [],
    );
  });

  it.each([
    { merchantId: '' },
    { merchantId: '12345678901' },
    { merchantId: '3002 607' },
    { hashKey: 'pwFHCqoQZGmho4w' },
    { hashKey: 'pwFHCqoQZGmho4w6x' },
    { hashIv: 'EkRm7iFT261dpev!' },
    { creditCheckCode: '5999a889' },
  ])('拒絕 %j', async (override) => {
    expect(await errorsOf({ ...valid, ...override })).toEqual(
      Object.keys(override),
    );
  });
});
