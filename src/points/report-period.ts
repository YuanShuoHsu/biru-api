import { utcTimestampParam } from '../common/utils/stats-buckets.js';
import { payrollPeriod } from '../payroll/payroll-calculation.js';

import { badRequestError } from './point-errors.js';

// asOf 是月底；當月為現在
export const reportPeriod = (month: string) => {
  const { start, end } = payrollPeriod(month);
  if (start.getTime() > Date.now())
    throw badRequestError('reportMonthNotStarted');
  const asOf = new Date(Math.min(end.getTime(), Date.now()));

  return {
    start: utcTimestampParam(start),
    end: utcTimestampParam(end),
    asOf: utcTimestampParam(asOf),
  };
};
