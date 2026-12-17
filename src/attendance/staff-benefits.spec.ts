import { staffBenefits, type StaffBenefitsInput } from './staff-benefits.js';

const HOUR = 3600;

const benefits = (input: Partial<StaffBenefitsInput>) =>
  staffBenefits({
    employmentType: 'fullTime',
    scheduledSeconds: 0,
    clockedIn: false,
    overtimeSeconds: 0,
    overtimeStarted: false,
    ...input,
  });

describe('staffBenefits', () => {
  it('gives nothing without a shift today', () => {
    expect(benefits({})).toEqual({
      employmentType: 'fullTime',
      drinks: { count: 0, available: 0 },
      meals: { count: 0, available: 0 },
      discountRate: null,
    });
  });

  it('holds a part-timer’s drink until they clock in', () => {
    expect(
      benefits({ employmentType: 'partTime', scheduledSeconds: 3 * HOUR }),
    ).toEqual({
      employmentType: 'partTime',
      drinks: { count: 1, available: 0 },
      meals: { count: 0, available: 0 },
      discountRate: 0.85,
    });
  });

  it('gives one drink for exactly four hours', () => {
    expect(
      benefits({ scheduledSeconds: 4 * HOUR, clockedIn: true }).drinks,
    ).toEqual({ count: 1, available: 1 });
  });

  it('gives two drinks past four hours', () => {
    expect(
      benefits({ scheduledSeconds: 4.5 * HOUR, clockedIn: true }).drinks,
    ).toEqual({ count: 2, available: 2 });
  });

  it('gives a full-timer no extra meal for 1.5 hours of overtime', () => {
    expect(
      benefits({
        scheduledSeconds: 8 * HOUR,
        clockedIn: true,
        overtimeSeconds: 1.5 * HOUR,
        overtimeStarted: true,
      }).meals,
    ).toEqual({ count: 1, available: 1 });
  });

  it('holds the overtime meal until the overtime starts', () => {
    expect(
      benefits({
        scheduledSeconds: 8 * HOUR,
        clockedIn: true,
        overtimeSeconds: 2 * HOUR,
      }).meals,
    ).toEqual({ count: 2, available: 1 });
  });

  it('releases the overtime meal once the overtime starts', () => {
    expect(
      benefits({
        scheduledSeconds: 8 * HOUR,
        clockedIn: true,
        overtimeSeconds: 2 * HOUR,
        overtimeStarted: true,
      }).meals,
    ).toEqual({ count: 2, available: 2 });
  });

  it('gives part-timers no meal even with overtime', () => {
    expect(
      benefits({
        employmentType: 'partTime',
        scheduledSeconds: 8 * HOUR,
        clockedIn: true,
        overtimeSeconds: 3 * HOUR,
        overtimeStarted: true,
      }).meals,
    ).toEqual({ count: 0, available: 0 });
  });

  it('gives no overtime meal without a workday shift today', () => {
    expect(
      benefits({ overtimeSeconds: 3 * HOUR, overtimeStarted: true }).meals,
    ).toEqual({ count: 0, available: 0 });
  });
});
