import { toPlatformInvoice } from './platform-invoice.js';

describe('toPlatformInvoice', () => {
  it.each([
    [{ businessNumber: '04595257' }, { type: 'company' }],
    [{ donateCode: '25885' }, { donateCode: '25885', type: 'donate' }],
    [
      { mobileBarcode: '/ABC1234' },
      { carrierType: 'mobile', type: 'personal' },
    ],
    [
      { certificate: 'AB12345678901234' },
      { carrierType: 'certificate', type: 'personal' },
    ],
  ])('%o', (input, expected) => {
    expect(toPlatformInvoice(input)).toMatchObject(expected);
  });

  it.each([
    { businessNumber: '12345678' },
    { donateCode: 'abc' },
    { mobileBarcode: 'ABC' },
    {},
  ])('格式不對或沒填時開紙本：%o', (input) => {
    const { carrierNum, customerIdentifier, donateCode, type } =
      toPlatformInvoice(input);

    expect({ carrierNum, customerIdentifier, donateCode, type }).toEqual({
      type: 'personal',
    });
  });
});
