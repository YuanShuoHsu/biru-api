import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { TaxRegistrationDto } from './tax-registration.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (await validate(plainToInstance(TaxRegistrationDto, fields))).map(
    ({ property }) => property,
  );

const valid = {
  taxId: '22099131',
  taxSuspendedFrom: '2027-03-01',
  taxResumedOn: null,
  taxDeregisteredOn: null,
};

describe('TaxRegistrationDto', () => {
  it('接受通過檢查碼的統編與日期，也接受 null 清除', async () => {
    expect(await errorsOf(valid)).toEqual([]);
    expect(
      await errorsOf({
        taxId: null,
        taxSuspendedFrom: null,
        taxResumedOn: null,
        taxDeregisteredOn: null,
      }),
    ).toEqual([]);
  });

  it('去掉統編前後的空白', async () => {
    const dto = plainToInstance(TaxRegistrationDto, {
      ...valid,
      taxId: ' 22099131 ',
    });
    expect(await validate(dto)).toEqual([]);
    expect(dto.taxId).toBe('22099131');
  });

  it.each([
    { taxId: '12345678' },
    { taxId: '2209913' },
    { taxId: undefined },
    { taxSuspendedFrom: '2027-02-30' },
    { taxResumedOn: '2027-06-01T00:00:00Z' },
    { taxDeregisteredOn: undefined },
  ])('拒絕 %j', async (override) => {
    expect(await errorsOf({ ...valid, ...override })).toEqual(
      Object.keys(override),
    );
  });
});
