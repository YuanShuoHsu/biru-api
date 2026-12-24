import { Inject, Injectable } from '@nestjs/common';

import { and, eq, gte, isNotNull, lt, sql } from 'drizzle-orm';

import { roundMoney } from '../common/utils/money.js';
import { attendanceEmployee } from '../db/schema/attendance.js';
import type { StaffBenefit } from '../db/schema/enums.js';
import { order, orderItem } from '../db/schema/orders.js';
import { staffMealSignature } from '../db/schema/staff-meals.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import { recipeCostSql } from '../inventory/pricing.js';
import { itemPackagingSql } from '../inventory/takeaway-packaging.js';
import { storeModifiersSql } from '../menus/store-modifier-sql.js';
import {
  isEffectiveOrder,
  isNotFullyRefunded,
} from '../orders/counted-orders.js';
import { refundedQuantity } from '../orders/staff-meals.js';
import { payrollPeriod } from '../payroll/payroll-calculation.js';

import {
  STAFF_MEAL_REPORT_NUMBER_FILTER_FIELDS,
  STAFF_MEAL_REPORT_STRING_FILTER_FIELDS,
  type StaffMealReportPageQueryDto,
  type StaffMealReportResponseDto,
  type StaffMealReportTotalsDto,
} from './dto/staff-meal-report.dto.js';
import { pageReportRows } from './report-paging.js';

// 營利事業所得稅查核準則第 88 條：伙食費每人每月 3,000 元內免視為薪資
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340051&flno=88
export const MONTHLY_STAFF_MEAL_LIMIT = 3000;

export interface StaffMealServing {
  // 沒有食譜或食材未定價時為 null
  cost: number | null;
  employeeId: string;
  employeeName: string;
  menuItemName: string;
  quantity: number;
  signedAt: Date;
  staffBenefit: StaffBenefit;
}

const sumOf = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0);

const totalsOf = (
  servings: StaffMealServing[],
): Omit<StaffMealReportTotalsDto, 'nonDeductible'> => {
  const servedOf = (benefit: StaffBenefit) =>
    sumOf(
      servings
        .filter(({ staffBenefit }) => staffBenefit === benefit)
        .map(({ quantity }) => quantity),
    );

  return {
    meals: servedOf('meal'),
    drinks: servedOf('drink'),
    cost: roundMoney(sumOf(servings.map(({ cost }) => cost ?? 0))),
    unpricedServings: sumOf(
      servings
        .filter(({ cost }) => cost === null)
        .map(({ quantity }) => quantity),
    ),
  };
};

@Injectable()
export class StaffMealReportService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async getStaffMealReport(
    organizationId: string,
    query: StaffMealReportPageQueryDto,
  ): Promise<StaffMealReportResponseDto> {
    const servings = await this.servingsOf(organizationId, query.month);
    const employees = new Map(
      servings.map(({ employeeId, employeeName }) => [
        employeeId,
        employeeName,
      ]),
    );
    const rows = [...employees].map(([employeeId, employeeName]) => {
      const totals = totalsOf(
        servings.filter((serving) => serving.employeeId === employeeId),
      );

      return {
        employeeId,
        employeeName,
        ...totals,
        nonDeductible: roundMoney(
          Math.max(totals.cost - MONTHLY_STAFF_MEAL_LIMIT, 0),
        ),
      };
    });

    return {
      month: query.month,
      monthlyLimit: MONTHLY_STAFF_MEAL_LIMIT,
      ...pageReportRows(rows, query, {
        values: (row) => ({ ...row }),
        stringFields: STAFF_MEAL_REPORT_STRING_FILTER_FIELDS,
        numberFields: STAFF_MEAL_REPORT_NUMBER_FILTER_FIELDS,
        textFields: STAFF_MEAL_REPORT_STRING_FILTER_FIELDS,
      }),
      totals: {
        ...totalsOf(servings),
        nonDeductible: roundMoney(
          sumOf(rows.map(({ nonDeductible }) => nonDeductible)),
        ),
      },
    };
  }

  // 加購與加價的客製由員工自己付費，不算供餐成本
  async servingsOf(
    organizationId: string,
    month: string,
  ): Promise<StaffMealServing[]> {
    const { start, end } = payrollPeriod(month);
    const { rows } = await this.db.execute<{
      cost: string | null;
      employeeId: string;
      employeeName: string;
      menuItemName: string;
      quantity: number;
      signedAt: string;
      staffBenefit: StaffBenefit;
    }>(sql`
      WITH recipe_cost AS (${recipeCostSql(organizationId)}),
      store_modifier AS (${storeModifiersSql(organizationId)}),
      served AS (
        SELECT
          ${orderItem.id} AS id,
          ${orderItem.menuItemId} AS menu_item_id,
          ${orderItem.menuItemName} AS menu_item_name,
          ${orderItem.modifiers} AS modifiers,
          ${orderItem.servingTemperatureLevel} AS serving_temperature_level,
          ${orderItem.cupSeal} AS cup_seal,
          ${orderItem.staffBenefit} AS staff_benefit,
          (${orderItem.orderQuantity} - ${refundedQuantity()})::int AS quantity,
          ${staffMealSignature.employeeId} AS employee_id,
          ${staffMealSignature.signedAt} AS signed_at,
          ${user.name} AS employee_name
        FROM ${staffMealSignature}
        JOIN ${order} ON ${order.id} = ${staffMealSignature.orderId}
        JOIN ${orderItem} ON ${orderItem.orderId} = ${order.id}
        JOIN ${attendanceEmployee} ON ${attendanceEmployee.id} = ${staffMealSignature.employeeId}
        JOIN ${user} ON ${user.id} = ${attendanceEmployee.userId}
        WHERE ${and(
          eq(order.sellerId, organizationId),
          isEffectiveOrder,
          isNotFullyRefunded,
          isNotNull(orderItem.staffBenefit),
          gte(staffMealSignature.signedAt, start),
          lt(staffMealSignature.signedAt, end),
        )}
      ),
      part AS (
        SELECT id, menu_item_id, NULL::text AS modifier_id, NULL::text AS packaging_recipe_id
        FROM served
        UNION ALL
        SELECT id, NULL, modifier.value ->> 'modifierId', NULL
        FROM served
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(modifiers, '[]'::jsonb)) AS modifier
        WHERE COALESCE((modifier.value ->> 'priceAdjustment')::numeric, 0) <= 0
        UNION ALL
        SELECT served.id, NULL, NULL, packaging.recipe_id
        FROM served
        CROSS JOIN LATERAL (${itemPackagingSql(organizationId, {
          addOns: sql`NULL::jsonb`,
          cupSeal: sql`served.cup_seal`,
          menuItemId: sql`served.menu_item_id`,
          modifiers: sql`served.modifiers`,
          servingTemperatureLevel: sql`served.serving_temperature_level`,
        })}) AS packaging
      ),
      serving_cost AS (
        SELECT
          part.id,
          CASE WHEN bool_and(recipe_cost.cost IS NOT NULL OR (part.modifier_id IS NOT NULL AND recipe_cost.modifier_id IS NULL))
            THEN SUM(COALESCE(recipe_cost.cost, 0))
          END AS cost
        FROM part
        LEFT JOIN store_modifier ON store_modifier.catalog_modifier_id = part.modifier_id
        LEFT JOIN recipe_cost ON CASE
          WHEN part.packaging_recipe_id IS NOT NULL THEN recipe_cost.recipe_id = part.packaging_recipe_id
          WHEN part.modifier_id IS NULL THEN recipe_cost.menu_item_id = part.menu_item_id
          ELSE recipe_cost.modifier_id = store_modifier.id
        END
        GROUP BY part.id
      )
      SELECT
        ROUND(serving_cost.cost * served.quantity, 2)::text AS cost,
        served.employee_id AS "employeeId",
        served.employee_name AS "employeeName",
        served.menu_item_name AS "menuItemName",
        served.quantity,
        (EXTRACT(EPOCH FROM served.signed_at) * 1000)::text AS "signedAt",
        served.staff_benefit AS "staffBenefit"
      FROM served
      JOIN serving_cost ON serving_cost.id = served.id
      WHERE served.quantity > 0
      ORDER BY served.employee_name, served.employee_id, served.signed_at, served.id
    `);

    return rows.map(({ cost, signedAt, ...row }) => ({
      ...row,
      cost: cost === null ? null : Number(cost),
      signedAt: new Date(Number(signedAt)),
    }));
  }
}
