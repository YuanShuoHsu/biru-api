import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const attendanceErrorCodes = [
  'activeShiftExists',
  'annualLeaveDeferralInUse',
  'annualLeaveDeferralInvalid',
  'annualLeaveOnDayOff',
  'attendanceAnnualLeaveNoticeExportTooLarge',
  'attendanceEmployeeExportTooLarge',
  'attendanceHolidaySubstituteExportTooLarge',
  'attendanceLeaveBalanceExportTooLarge',
  'attendanceLeaveCaseExportTooLarge',
  'attendanceParentalReturnExportTooLarge',
  'attendanceSettingsModified',
  'attendanceShiftExportTooLarge',
  'availabilityDateOutOfRange',
  'belowMinimumWorkingAge',
  'belowStatutoryPaidPercent',
  'calendarLeaveInterval',
  'calendarLeavePayRequired',
  'calendarRangeTooLong',
  'cancelIrreversible',
  'cancelReasonRequired',
  'cannotReviewOwnDraft',
  'cannotReviewSelf',
  'childLaborHoursExceeded',
  'childLaborNightWork',
  'childLaborRestDay',
  'consecutiveWorkdaysExceeded',
  'earningTypeInUse',
  'earningTypeNameTaken',
  'correctionSourceChanged',
  'dailyHoursExceeded',
  'dayKindRequired',
  'dayOffShiftNotAllowed',
  'emergencyDetailsRequired',
  'employeeInUse',
  'employeeNotInTeam',
  'employeeNotEnabled',
  'employmentInsuranceExemptionInvalid',
  'employmentInsuranceIneligible',
  'employmentInsuranceRequired',
  'employmentWindowConflict',
  'employmentWindowRequestConflict',
  'futureCorrection',
  'futureRecordDate',
  'healthCheckExists',
  'healthInsuranceExemptionInvalid',
  'healthInsuranceRequired',
  'healthSupplementExemptionInvalid',
  'foreignTaxIdentityRequired',
  'holidayCalendarMissing',
  'holidaySubstituteInvalid',
  'idempotencyConflict',
  'implausibleMinimumWage',
  'inconsistentDayKind',
  'indigenousHolidayInUse',
  'childcareLeaveInterval',
  'childcareLeaveLimit',
  'childcareLeaveUnderThreeLimit',
  'childcareReductionInvalid',
  'indigenousHolidayInvalid',
  'insufficientLeaveBalance',
  'invalidEarningType',
  'invalidEmergencyDetails',
  'invalidEventSequence',
  'invalidInterval',
  'invalidIp',
  'invalidLeaveCase',
  'invalidParentalInterval',
  'invalidPayrollState',
  'invalidTaxId',
  'ipNotAllowed',
  'jobSearchLeaveInvalid',
  'laborInsuranceExemptionInvalid',
  'laborInsuranceRequired',
  'leaveCaseExists',
  'leaveCaseGrantRequired',
  'leaveCaseInUse',
  'leaveCaseIntervalConflict',
  'leaveCaseRequired',
  'leaveOutsideShift',
  'leavePolicyRequired',
  'leavePolicyRulesRequired',
  'leaveTypeInUse',
  'locationNotAllowed',
  'maternalNightWork',
  'maternityLeaveEnded',
  'maternityReturnTooEarly',
  'medicalCertificateRequired',
  'medicalLeaveInterval',
  'memberNotFound',
  'menstrualDayLimit',
  'monthlyOvertimeExceeded',
  'noShifts',
  'nonResidentPaymentNotFound',
  'notFound',
  'openShiftClosed',
  'otherStorePayrollLocked',
  'outsideShiftWindow',
  'occupationalIndustryInvalid',
  'overlappingAttendance',
  'overlappingAvailability',
  'overlappingLeave',
  'overlappingOtherStoreShift',
  'overlappingOvertimeExtensions',
  'overlappingShift',
  'overtimeAgreementRequired',
  'overtimeRevocationPending',
  'overtimeStarted',
  'parentalChildExists',
  'parentalChildInUse',
  'parentalChildMismatch',
  'parentalChildRequired',
  'parentalChildUnassigned',
  'parentalDailyLimit',
  'parentalLeaveActive',
  'parentalPeriodTooShort',
  'parentalReturnInvalid',
  'parentalReturnPending',
  'parentalReturnStale',
  'parentalShortLimit',
  'parentalTotalLimit',
  'partTimeLadderRequiresPartTime',
  'payrollBlocked',
  'payrollExportTooLarge',
  'payrollLocked',
  'payrollReviewed',
  'payrollRuleSetMissing',
  'payrollSourceChanged',
  'payrollTermsRequired',
  'payrollViolationsUnacknowledged',
  'pendingRequestExists',
  'pensionIneligible',
  'pensionRequired',
  'periodOvertimeExceeded',
  'reasonRequired',
  'requestAlreadyReviewed',
  'reservedMakeupRest',
  'restDayDesignationConflict',
  'scheduledDailyHoursExceeded',
  'settingsRequired',
  'shiftChangeOutdated',
  'shiftChangePending',
  'shiftDraftsModified',
  'shiftHasCorrection',
  'shiftHasRecords',
  'shiftRequired',
  'shiftRestTooShort',
  'shiftStarted',
  'shiftTooLong',
  'shiftTypeNameTaken',
  'shiftTypeTooLong',
  'splitLeaveByYear',
  'statutoryBalanceAutomatic',
  'statutoryLeaveTypeLocked',
  'storeTravelNotFound',
  'storeTravelTimeRequired',
  'storeTravelTimeTooShort',
  'studentWeeklyHoursExceeded',
  'swapCounterpartPending',
  'taxIdentityRequired',
  'terminationProtected',
  'terminationReasonRequired',
  'weeklyRestRequired',
  'withholdingUnitRequired',
  'workPermitRequired',
] as const;

export type AttendanceErrorCode = (typeof attendanceErrorCodes)[number];

const translate = (code: AttendanceErrorCode, args?: Record<string, unknown>) =>
  currentI18n()?.t(`common.attendance.${code}`, {
    args,
  }) ?? code;

const errorBody = (
  code: AttendanceErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message: translate(code, args),
});

export const badRequestError = (
  code: AttendanceErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (code: AttendanceErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const cancelIrreversibleError = (reason: AttendanceErrorCode) =>
  new ConflictException({
    error: 'Conflict',
    ...errorBody('cancelIrreversible'),
    reason,
    reasonMessage: translate(reason),
  });

export const forbiddenError = (code: AttendanceErrorCode) =>
  new ForbiddenException({ error: 'Forbidden', ...errorBody(code) });

export const notFoundError = (code: AttendanceErrorCode = 'notFound') =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });

export const attendanceErrorCodeOf = (
  error: unknown,
): AttendanceErrorCode | undefined => {
  if (!(error instanceof HttpException) || error instanceof NotFoundException)
    return undefined;

  const response = error.getResponse();
  const code =
    typeof response === 'object' && 'code' in response
      ? response.code
      : undefined;

  return attendanceErrorCodes.find((value) => value === code);
};

export const shiftError = (error: unknown, shift: string) => {
  if (!(error instanceof HttpException)) return error;

  const response = error.getResponse() as Record<string, unknown>;
  const message = error.message;

  return new HttpException(
    {
      ...response,
      message:
        currentI18n()?.t('common.attendance.shiftError', {
          args: { message, shift },
        }) ?? `${shift}: ${message}`,
    },
    error.getStatus(),
  );
};

export const runBatch = async (
  ids: string[],
  run: (id: string) => Promise<unknown>,
) => {
  const succeeded: string[] = [];
  const skipped: {
    id: string;
    message: string;
    reason: AttendanceErrorCode;
  }[] = [];
  for (const id of new Set(ids)) {
    try {
      await run(id);
      succeeded.push(id);
    } catch (error) {
      const reason = attendanceErrorCodeOf(error);
      if (!reason) throw error;
      skipped.push({ id, message: translate(reason), reason });
    }
  }
  return { succeeded, skipped };
};
