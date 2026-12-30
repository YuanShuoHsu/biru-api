import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { asc, desc, eq, type SQL } from 'drizzle-orm';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import {
  partner,
  partnerCommissionPlan,
  type PartnerCommissionPlan,
} from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  CreatePartnerCommissionPlanDto,
  PartnerCommissionPlanDto,
  UpdatePartnerCommissionPlanDto,
} from './dto/partner-commission-plan.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './partner-errors.js';

const assertValues = (
  commissionType: PartnerCommissionPlan['commissionType'],
  values: number[],
) => {
  if (commissionType === 'percentage' && values.some((value) => value > 100))
    throw badRequestError('percentageTooHigh');
  if (
    commissionType === 'fixed' &&
    !values.every((value) => Number.isInteger(value))
  )
    throw badRequestError('fixedValueNotInteger');
};

@Injectable()
export class PartnerCommissionPlansService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private async find(where?: SQL): Promise<PartnerCommissionPlanDto[]> {
    const rows = await this.db
      .select({
        plan: partnerCommissionPlan,
        partnerCount: this.db.$count(
          partner,
          eq(partner.commissionPlanId, partnerCommissionPlan.id),
        ),
      })
      .from(partnerCommissionPlan)
      .where(where)
      .orderBy(
        desc(partnerCommissionPlan.createdAt),
        asc(partnerCommissionPlan.id),
      );

    return rows.map(({ plan, partnerCount }) => ({
      ...plan,
      currency: BRAND_CURRENCY,
      partnerCount,
    }));
  }

  findAll(): Promise<PartnerCommissionPlanDto[]> {
    return this.find();
  }

  private async findOne(id: string): Promise<PartnerCommissionPlanDto> {
    const [found] = await this.find(eq(partnerCommissionPlan.id, id));
    if (!found) throw notFoundError('commissionPlanNotFound');

    return found;
  }

  async create({
    commissionType,
    commissionValue,
    name,
    newCustomerCommissionValue = null,
  }: CreatePartnerCommissionPlanDto): Promise<PartnerCommissionPlanDto> {
    assertValues(commissionType, [
      commissionValue,
      newCustomerCommissionValue ?? 0,
    ]);

    const id = randomUUID();
    await this.db.insert(partnerCommissionPlan).values({
      id,
      name,
      commissionType,
      commissionValue: commissionValue.toFixed(2),
      newCustomerCommissionValue:
        newCustomerCommissionValue?.toFixed(2) ?? null,
    });

    return this.findOne(id);
  }

  async update(
    id: string,
    dto: UpdatePartnerCommissionPlanDto,
  ): Promise<PartnerCommissionPlanDto> {
    await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select()
        .from(partnerCommissionPlan)
        .where(eq(partnerCommissionPlan.id, id))
        .for('update');
      if (!found) throw notFoundError('commissionPlanNotFound');

      const commissionType = dto.commissionType ?? found.commissionType;
      const commissionValue =
        dto.commissionValue ?? Number(found.commissionValue);
      const newCustomerCommissionValue =
        dto.newCustomerCommissionValue === undefined
          ? found.newCustomerCommissionValue === null
            ? null
            : Number(found.newCustomerCommissionValue)
          : dto.newCustomerCommissionValue;
      assertValues(commissionType, [
        commissionValue,
        newCustomerCommissionValue ?? 0,
      ]);

      await tx
        .update(partnerCommissionPlan)
        .set({
          name: dto.name,
          commissionType,
          commissionValue: commissionValue.toFixed(2),
          newCustomerCommissionValue:
            newCustomerCommissionValue?.toFixed(2) ?? null,
          updatedAt: new Date(),
        })
        .where(eq(partnerCommissionPlan.id, id));
    });

    return this.findOne(id);
  }

  async remove(id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ id: partnerCommissionPlan.id })
        .from(partnerCommissionPlan)
        .where(eq(partnerCommissionPlan.id, id))
        .for('update');
      if (!found) throw notFoundError('commissionPlanNotFound');

      const [used] = await tx
        .select({ id: partner.id })
        .from(partner)
        .where(eq(partner.commissionPlanId, id))
        .limit(1);
      if (used) throw conflictError('commissionPlanInUse');

      await tx
        .delete(partnerCommissionPlan)
        .where(eq(partnerCommissionPlan.id, id));
    });
  }
}
