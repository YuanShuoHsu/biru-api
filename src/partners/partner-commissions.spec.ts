import { deductionsOf } from './partner-commissions.js';

const rules = {
  healthSupplementRateBp: 211,
  withholdingExemptTaxCents: '200000',
};

describe('分潤的扣繳與補充保險費', () => {
  it.each([
    [30_000, 3_000, 633],
    [20_000, 0, 422],
    [20_005, 2_001, 422],
    [19_999, 0, 0],
    [20_000_000, 2_000_000, 211_000],
    [0, 0, 0],
  ])(
    '境內居住者 %i 元扣繳 %i 元、補充保險費 %i 元',
    (payable, withholdingTax, healthSupplement) => {
      expect(
        deductionsOf(
          payable,
          { isHealthSupplementExempt: false, payeeType: 'residentIndividual' },
          rules,
        ),
      ).toEqual({ healthSupplement, withholdingTax });
    },
  );

  it('非境內居住者扣 20%，沒有 2,000 元的免扣', () => {
    expect(
      deductionsOf(
        1_000,
        { isHealthSupplementExempt: true, payeeType: 'nonResidentIndividual' },
        rules,
      ),
    ).toEqual({ healthSupplement: 0, withholdingTax: 200 });
  });

  it('公司行號不扣繳', () => {
    expect(
      deductionsOf(
        100_000,
        { isHealthSupplementExempt: false, payeeType: 'company' },
        rules,
      ),
    ).toEqual({ healthSupplement: 0, withholdingTax: 0 });
  });
});
