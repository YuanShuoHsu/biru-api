import type { TaiwanInsurance } from '../db/schema/payroll.js';

import {
  currentGrade,
  deriveInsurance,
  employerCosts,
  insuranceGrade,
  insuranceViolations,
  laborGradesFor,
  tableWithholding,
  taiwanDeductions,
} from './taiwan-rules.js';
import { taiwan2026 } from './taiwan-rules.fixture.js';

const insurance: TaiwanInsurance = {
  laborCoverage: 'both',
  laborBasis: 29500,
  occupationalBasis: 29500,
  healthBasis: 29500,
  healthDependents: 0,
  pensionBasis: 29500,
  voluntaryPercent: 0,
  employerPercent: 6,
  taxMethod: 'resident5',
  withholdingDependents: 0,
};
describe('Taiwan 2026 contributions', () => {
  it('matches the NHI 29500 grade and caps dependents at three', () => {
    expect(
      taiwanDeductions(taiwan2026, insurance, 2950000n).healthInsuranceCents,
    ).toBe('45800');
    expect(
      taiwanDeductions(
        taiwan2026,
        { ...insurance, healthDependents: 4 },
        2950000n,
      ).healthInsuranceCents,
    ).toBe('183200');
  });
  it('separates labor and employment rounding and employer pension', () => {
    const result = taiwanDeductions(taiwan2026, insurance, 2950000n);
    expect(result.laborInsuranceCents).toBe('73800');
    expect(result.employerPensionCents).toBe('177000');
    expect(result.withholdingCents).toBe('0');
  });
  it('charges employment insurance on its own wage cap once the period has one', () => {
    const rules = {
      ...taiwan2026,
      laborPercentBp: 1200,
      employmentInsuredWageCap: 50600,
    };
    const employment = (
      ruleSet: typeof taiwan2026,
      laborBasis: number,
      occupationalBasis: number,
    ) => {
      const terms = { ...insurance, laborBasis, occupationalBasis };
      const employee = taiwanDeductions(ruleSet, terms, 6000000n);
      const labor = taiwanDeductions(
        ruleSet,
        { ...terms, laborCoverage: 'labor' },
        6000000n,
      );
      const costs = employerCosts(ruleSet, terms, {
        contributionDays: 30,
        healthCharged: true,
        occupationalAccidentRateMicros: 1300,
      });
      const cost = (code: string) =>
        costs.find((item) => item.code === code)?.amountCents;

      return {
        employee:
          Number(employee.laborInsuranceCents) -
          Number(labor.laborInsuranceCents),
        employer: cost('employmentInsurance'),
        employerLabor: cost('laborInsurance'),
      };
    };

    expect(employment(taiwan2026, 45800, 72800)).toMatchObject({
      employee: 9200,
      employer: '32100',
    });
    expect(employment(rules, 45800, 72800)).toEqual({
      employee: 10100,
      employer: '35400',
      employerLabor: '384700',
    });
    expect(employment(rules, 45800, 48200)).toMatchObject({
      employee: 9600,
      employer: '33700',
    });
    expect(employment(rules, 45800, 45800)).toMatchObject({
      employee: 9200,
      employer: '32100',
    });
    expect(employment(rules, 11100, 30900)).toMatchObject({
      employee: 2200,
      employer: '7800',
    });
  });
  it('applies the elected resident 5% rate', () => {
    expect(
      taiwanDeductions(taiwan2026, insurance, 6000000n).withholdingCents,
    ).toBe('300000');
  });
  it('reproduces the 2026 salary withholding table cell by cell', () => {
    const table = taiwan2026.withholdingTable;
    const cell = (dollars: number, dependents: number) =>
      tableWithholding(table, BigInt(dollars) * 100n, dependents) / 100n;
    expect(cell(90500, 0)).toBe(2000n);
    expect(cell(90800, 0)).toBe(2020n);
    expect(cell(99001, 1)).toBe(2020n);
    expect(cell(101200, 0)).toBe(2560n);
    expect(cell(165600, 0)).toBe(10340n);
    expect(cell(281200, 0)).toBe(33450n);
    expect(cell(483400, 0)).toBe(94100n);
    expect(cell(500000, 2)).toBe(93970n);
    expect(cell(500000, 11)).toBe(71230n);
  });
  it('withholds by the table and exempts tax of 2,000 or less', () => {
    const table = { ...insurance, taxMethod: 'table' as const };
    expect(taiwanDeductions(taiwan2026, table, 9050000n).withholdingCents).toBe(
      '0',
    );
    expect(taiwanDeductions(taiwan2026, table, 9080000n).withholdingCents).toBe(
      '202000',
    );
  });
  it('withholds the part-time health supplement from pay of the minimum wage or more', () => {
    const uninsured = { ...insurance, healthBasis: 0 };
    expect(
      taiwanDeductions(taiwan2026, uninsured, 2949900n).healthSupplementCents,
    ).toBe('0');
    expect(
      taiwanDeductions(taiwan2026, uninsured, 3000000n).healthSupplementCents,
    ).toBe('63300');
    expect(
      taiwanDeductions(
        taiwan2026,
        { ...uninsured, healthSupplementExemption: 'secondCategory' },
        3000000n,
      ).healthSupplementCents,
    ).toBe('0');
    expect(
      taiwanDeductions(taiwan2026, insurance, 3000000n).healthSupplementCents,
    ).toBe('0');
  });
});

describe('Insurance grade ladders', () => {
  it('maps a wage up to the covering grade and caps at the ceiling', () => {
    expect(insuranceGrade(29500, taiwan2026.laborGrades)).toBe(29500);
    expect(insuranceGrade(29501, taiwan2026.laborGrades)).toBe(30300);
    expect(insuranceGrade(120000, taiwan2026.laborGrades)).toBe(45800);
    expect(insuranceGrade(120000, taiwan2026.healthGrades)).toBe(120900);
    expect(insuranceGrade(999999, taiwan2026.healthGrades)).toBe(313000);
  });
  it('does not accept a superseded grade such as the 2025 floor', () => {
    expect(insuranceGrade(28590, taiwan2026.laborGrades)).not.toBe(28590);
  });
  it('accepts only an exact grade of the ladder, or an uninsured zero', () => {
    expect(currentGrade(0, taiwan2026.laborGrades)).toBe(true);
    expect(currentGrade(0, taiwan2026.healthGrades)).toBe(true);
    expect(currentGrade(29500, taiwan2026.laborGrades)).toBe(true);
    expect(currentGrade(30000, taiwan2026.laborGrades)).toBe(false);
    expect(currentGrade(28590, taiwan2026.laborGrades)).toBe(false);
    expect(currentGrade(50000, taiwan2026.laborGrades)).toBe(false);
    expect(currentGrade(45800, taiwan2026.laborGrades)).toBe(true);
  });
  it('uses the part-time labor ladder only for part-time insureds', () => {
    const general = laborGradesFor(taiwan2026, insurance);
    const partTime = laborGradesFor(taiwan2026, {
      ...insurance,
      laborLadder: 'partTime',
    });
    expect(currentGrade(11100, general)).toBe(false);
    expect(currentGrade(11100, partTime)).toBe(true);
    expect(currentGrade(28590, partTime)).toBe(true);
    expect(currentGrade(12000, partTime)).toBe(false);
    expect(partTime[partTime.length - 1]).toBe(45800);
  });
});

describe('Deriving insurance terms', () => {
  const input = {
    healthDependents: 0,
    voluntaryPercent: 0,
    employerPercent: 6,
    taxMethod: 'resident5' as const,
    withholdingDependents: 0,
    voluntaryHealthInsurance: false,
  };
  const context = {
    age: 30,
    fullTime: false,
    laborInsuranceMandatory: false,
    legalStatus: 'national' as const,
    month: '2026-12',
    referenceWage: 20000,
    weeklyMinutes: 600,
    worksEveryBusinessDay: false,
  };
  it('insures health at this store once weekly hours reach 12', () => {
    expect(
      deriveInsurance(taiwan2026, input, { ...context, weeklyMinutes: 720 })
        .healthBasis,
    ).toBeGreaterThan(0);
    expect(deriveInsurance(taiwan2026, input, context).healthBasis).toBe(0);
    expect(
      deriveInsurance(
        taiwan2026,
        { ...input, voluntaryHealthInsurance: true },
        context,
      ).healthBasis,
    ).toBeGreaterThan(0);
  });
  it('drops the supplement exemption once health is insured here', () => {
    expect(
      deriveInsurance(
        taiwan2026,
        { ...input, healthSupplementExemption: 'secondCategory' },
        { ...context, weeklyMinutes: 720 },
      ).healthSupplementExemption,
    ).toBeUndefined();
  });
  it('insures labor only when the unit is bound to', () => {
    expect(deriveInsurance(taiwan2026, input, context).laborCoverage).toBe(
      'employment',
    );
    expect(
      deriveInsurance(taiwan2026, input, {
        ...context,
        laborInsuranceMandatory: true,
      }).laborCoverage,
    ).toBe('both');
  });

  describe('employment insurance age cap removed from 2027-01', () => {
    const senior = { ...context, age: 66, laborInsuranceMandatory: true };
    const violations = (
      terms: Parameters<typeof insuranceViolations>[0],
      month: string,
    ) =>
      insuranceViolations(terms, { ...senior, month }).filter((violation) =>
        /^(employment|labor)Insurance/.test(violation),
      );

    it('insures a 66-year-old for employment but never for labor', () => {
      const before = deriveInsurance(taiwan2026, input, senior);
      const after = deriveInsurance(taiwan2026, input, {
        ...senior,
        month: '2027-01',
      });

      expect(before).toMatchObject({ laborBasis: 0, laborCoverage: 'none' });
      expect(after.laborCoverage).toBe('employment');
      expect(after.laborBasis).toBeGreaterThan(0);
      expect(violations(before, '2026-12')).toEqual([]);
      expect(violations(after, '2026-12')).toEqual([
        'employmentInsuranceIneligible',
      ]);
      expect(violations(before, '2027-01')).toEqual([
        'employmentInsuranceRequired',
      ]);
      expect(violations(after, '2027-01')).toEqual([]);
    });
    it('keeps both insurances through age 65', () => {
      for (const month of ['2026-12', '2027-01'])
        expect(
          deriveInsurance(taiwan2026, input, { ...senior, age: 65, month })
            .laborCoverage,
        ).toBe('both');
    });
    it('still excludes an employee who has claimed old-age benefits', () => {
      for (const exemption of [
        { laborInsuranceExemption: 'oldAgeBenefit' as const },
        { employmentInsuranceExemption: 'oldAgeBenefit' as const },
      ]) {
        const terms = deriveInsurance(
          taiwan2026,
          { ...input, ...exemption },
          { ...senior, month: '2027-01' },
        );

        expect(terms).toMatchObject({
          employmentInsuranceExemption: 'oldAgeBenefit',
          laborCoverage: 'none',
        });
        expect(violations(terms, '2027-01')).toEqual([]);
      }
    });
    it('still excludes other foreign workers and children under 15', () => {
      expect(
        deriveInsurance(taiwan2026, input, {
          ...senior,
          legalStatus: 'otherForeigner',
          month: '2027-01',
        }).laborCoverage,
      ).toBe('none');
      expect(
        deriveInsurance(taiwan2026, input, {
          ...senior,
          age: 14,
          month: '2027-01',
        }).laborCoverage,
      ).toBe('none');
    });
  });
});
