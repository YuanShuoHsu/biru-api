import { sql, type SQL } from 'drizzle-orm';

import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  type FoodHygieneStatus,
  type HygieneTrainingMissedYear,
} from '../db/schema/attendance.js';

import { platformTodaySql } from './work-permit-status.js';

// 食品良好衛生規範準則 §5 附件二 一、（一）：聘僱前經醫療機構檢查合格、之後每年至少檢查一次；
// 新進至少三小時教育訓練、在職每年至少三小時
// https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=L0040122
// 健康檢查的「每年」以年度判定，年度內任一日期皆可（食藥署問答集 Q12），年度取曆年；教育訓練比照，到職當年只需新進時數
// https://health.tainan.gov.tw/warehouse/BEE6D7F2-CBB8-4C62-A37A-9F37F54DDBC0/F_1756951599814e.pdf
const HYGIENE_TRAINING_MINUTES = 180;
export const FOOD_HYGIENE_NOTICE_DAYS = 30;

const requiredMinutes = sql.raw(String(HYGIENE_TRAINING_MINUTES));
const noticeDays = sql.raw(String(FOOD_HYGIENE_NOTICE_DAYS));

const platformDateSql = (value: SQL) =>
  sql`(${value} AT TIME ZONE ${PLATFORM_TIMEZONE})::date`;

const hiredOnSql = platformDateSql(sql`${attendanceEmployee.hiredAt}`);

const employedSql = sql`(${attendanceEmployee.id} IS NOT NULL AND (${attendanceEmployee.terminatedAt} IS NULL OR ${attendanceEmployee.terminatedAt} > now()))`;

export const healthCheckExpiresOnSql = sql<
  string | null
>`CASE WHEN ${employedSql} THEN (
  SELECT to_char(make_date(extract(year FROM max(health.checked_on)::date)::int + 1, 12, 31), 'YYYY-MM-DD')
  FROM attendance_health_check health
  WHERE health.employee_id = ${attendanceEmployee.id} AND health.voided_at IS NULL
) END`;

export const healthCheckStatusSql = sql<FoodHygieneStatus | null>`CASE
  WHEN ${employedSql} IS NOT TRUE THEN NULL
  WHEN coalesce(${healthCheckExpiresOnSql}::date < ${platformTodaySql}, true) THEN 'invalid'
  WHEN ${healthCheckExpiresOnSql}::date - ${platformTodaySql} <= ${noticeDays} THEN 'expiring'
  ELSE 'valid' END`;

const trainingMinutesSql = (condition: SQL) => sql`(
  SELECT coalesce(sum(training.minutes), 0)::int
  FROM attendance_hygiene_training training
  WHERE training.employee_id = ${attendanceEmployee.id} AND training.voided_at IS NULL AND ${condition}
)`;

// 到職隔年起、已開始的每個曆年：since 起、until（不含）止
const trainingYearsSql = sql`(
  SELECT span.since, span.until, ${trainingMinutesSql(
    sql`training.trained_on::date >= span.since AND training.trained_on::date < span.until`,
  )} AS minutes
  FROM (
    SELECT make_date(year, 1, 1) AS since, make_date(year + 1, 1, 1) AS until
    FROM generate_series(extract(year FROM ${hiredOnSql})::int + 1, extract(year FROM ${platformTodaySql})::int) AS year
  ) span
)`;

// 上一年度未滿時，要等目前年度補滿才恢復；更早的缺漏只列在 missedYears
export const hygieneTrainingStatusSql = sql<FoodHygieneStatus | null>`CASE
  WHEN ${employedSql} IS NOT TRUE THEN NULL
  WHEN ${trainingMinutesSql(sql`training.category = 'newHire'`)} < ${requiredMinutes} THEN 'invalid'
  ELSE coalesce((
    SELECT CASE
      WHEN latest.minutes >= ${requiredMinutes} THEN 'valid'
      WHEN latest.previous < ${requiredMinutes} THEN 'invalid'
      WHEN latest.until - 1 - ${platformTodaySql} <= ${noticeDays} THEN 'expiring'
      ELSE 'valid' END
    FROM (
      SELECT until, minutes, lag(minutes) OVER (ORDER BY since) AS previous
      FROM ${trainingYearsSql} years
      ORDER BY since DESC
      LIMIT 1
    ) latest
  ), 'valid') END`;

export const hygieneTrainingMissedYearsSql = sql<
  HygieneTrainingMissedYear[]
>`CASE WHEN ${attendanceEmployee.id} IS NULL THEN '[]'::json ELSE (
  SELECT coalesce(json_agg(json_build_object(
    'from', to_char(since, 'YYYY-MM-DD'),
    'to', to_char(until - 1, 'YYYY-MM-DD'),
    'minutes', minutes
  ) ORDER BY since), '[]'::json)
  FROM ${trainingYearsSql} years
  WHERE minutes < ${requiredMinutes}
    AND until <= least(${platformTodaySql}, ${platformDateSql(sql`${attendanceEmployee.terminatedAt}`)})
) END`;

const statusOrder = (status: SQL) =>
  sql`CASE ${status} WHEN 'invalid' THEN ${sql.raw('0')} WHEN 'expiring' THEN ${sql.raw('1')} WHEN 'valid' THEN ${sql.raw('2')} END`;

export const healthCheckOrderSql = statusOrder(healthCheckStatusSql);
export const hygieneTrainingOrderSql = statusOrder(hygieneTrainingStatusSql);
