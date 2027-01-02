import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { VoidInvoiceDto } from './void-invoice.dto.js';

const invalidFieldsOf = async (invoice?: object) =>
  (
    await validate(
      plainToInstance(VoidInvoiceDto, {
        buyerConsented: true,
        invoice,
        reason: '開錯',
      }),
    )
  ).flatMap(({ children, property }) =>
    children?.length ? children.map((child) => child.property) : [property],
  );

const company = {
  customerAddr: '台北市中正區愛國西路2號',
  customerIdentifier: '22099131',
  customerName: '範例公司',
  type: 'company',
};

describe('VoidInvoiceDto', () => {
  it.each([
    undefined,
    { type: 'personal' },
    { carrierNum: '/ABC1234', carrierType: 'mobile', type: 'personal' },
    {
      carrierNum: 'AB12345678901234',
      carrierType: 'certificate',
      type: 'personal',
    },
    company,
    { donateCode: '919', type: 'donate' },
  ])('接受 %j', async (invoice) => {
    expect(await invalidFieldsOf(invoice)).toEqual([]);
  });

  it.each([
    [{}, ['type']],
    [
      { carrierNum: 'ABC', carrierType: 'mobile', type: 'personal' },
      ['carrierNum'],
    ],
    [{ carrierType: 'certificate', type: 'personal' }, ['carrierNum']],
    [{ ...company, customerIdentifier: '12345678' }, ['customerIdentifier']],
    [
      { customerIdentifier: '22099131', type: 'company' },
      ['customerName', 'customerAddr'],
    ],
    [{ type: 'donate' }, ['donateCode']],
  ])('拒絕 %j', async (invoice, fields) => {
    expect(await invalidFieldsOf(invoice)).toEqual(fields);
  });

  it.each([undefined, false, 'true'])(
    '買受人同意為 %j 時拒絕',
    async (buyerConsented) => {
      const errors = await validate(
        plainToInstance(VoidInvoiceDto, { buyerConsented, reason: '開錯' }),
      );

      expect(errors.map(({ property }) => property)).toEqual([
        'buyerConsented',
      ]);
    },
  );
});
