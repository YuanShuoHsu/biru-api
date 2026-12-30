import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { and, eq, type SQL } from 'drizzle-orm';

import { BRAND_CURRENCY } from '../common/constants/currency-rules.js';
import { findOrganizationCurrencies } from '../common/utils/organizations.js';
import { isForeignKeyViolation } from '../common/utils/pg-errors.js';
import { rethrowCodeExists } from '../coupons/coupon-errors.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { coupon } from '../db/schema/coupons.js';
import { type Partner, partner, partnerCode } from '../db/schema/partners.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { hashSecret, randomSecret } from '../tablets/tablet-credentials.js';

import type {
  CreatePartnerCodeDto,
  CreatePartnerDto,
  PartnerCodeDto,
  PartnerDto,
  PartnerResultsLinkDto,
  UpdatePartnerCodeDto,
  UpdatePartnerDto,
} from './dto/partner.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './partner-errors.js';

const TREAT_LIMITS = { newCustomerOnly: false, totalLimit: 1 };

const rethrowPlanNotFound = (error: unknown): never => {
  if (isForeignKeyViolation(error))
    throw badRequestError('commissionPlanNotFound');
  throw error;
};

@Injectable()
export class PartnersService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly couponsService: CouponsService,
  ) {}

  private async find(where?: SQL): Promise<PartnerDto[]> {
    const rows = await this.db.query.partner.findMany({
      columns: { commissionPlanId: false, resultsTokenHash: false },
      where,
      orderBy: (table, { asc, desc }) => [desc(table.createdAt), asc(table.id)],
      with: {
        codes: {
          orderBy: (table, { asc, desc }) => [
            desc(table.createdAt),
            asc(table.couponId),
          ],
          with: { coupon: true },
        },
        commissionPlan: { columns: { createdAt: false, updatedAt: false } },
      },
    });

    return rows.map(({ codes, commissionPlan, ...row }) => ({
      ...row,
      commissionPlan: { ...commissionPlan, currency: BRAND_CURRENCY },
      codes: codes.map(({ coupon, disabledAt, isTreat }) => ({
        ...coupon,
        disabledAt,
        isTreat,
      })),
    }));
  }

  findAll(): Promise<PartnerDto[]> {
    return this.find();
  }

  async findOne(id: string): Promise<PartnerDto> {
    const [found] = await this.find(eq(partner.id, id));
    if (!found) throw notFoundError('notFound');

    return found;
  }

  async create({
    commissionPlanId,
    contact,
    isHealthSupplementExempt,
    name,
    note,
    payeeType,
  }: CreatePartnerDto): Promise<PartnerDto> {
    const id = randomUUID();
    await this.db
      .insert(partner)
      .values({
        id,
        commissionPlanId,
        contact: contact || null,
        isHealthSupplementExempt,
        name,
        note: note || null,
        payeeType,
      })
      .catch(rethrowPlanNotFound);

    return this.findOne(id);
  }

  async update(
    id: string,
    {
      commissionPlanId,
      contact,
      isHealthSupplementExempt,
      name,
      note,
      payeeType,
    }: UpdatePartnerDto,
  ): Promise<PartnerDto> {
    await this.db
      .update(partner)
      .set({
        commissionPlanId,
        contact: contact === undefined ? undefined : contact || null,
        isHealthSupplementExempt,
        name,
        note: note === undefined ? undefined : note || null,
        payeeType,
        updatedAt: new Date(),
      })
      .where(eq(partner.id, id))
      .catch(rethrowPlanNotFound);

    return this.findOne(id);
  }

  async createResultsLink(id: string): Promise<PartnerResultsLinkDto> {
    const token = randomSecret();
    await this.setResultsToken(id, {
      resultsTokenCreatedAt: new Date(),
      resultsTokenHash: hashSecret(token),
    });

    return { token };
  }

  async removeResultsLink(id: string): Promise<void> {
    await this.setResultsToken(id, {
      resultsTokenCreatedAt: null,
      resultsTokenHash: null,
    });
  }

  private async setResultsToken(
    id: string,
    values: Pick<Partner, 'resultsTokenCreatedAt' | 'resultsTokenHash'>,
  ): Promise<void> {
    const updated = await this.db
      .update(partner)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(partner.id, id))
      .returning({ id: partner.id });
    if (!updated.length) throw notFoundError('notFound');
  }

  async remove(id: string): Promise<void> {
    const deleted = await this.db
      .delete(partner)
      .where(eq(partner.id, id))
      .returning({ id: partner.id })
      .catch((error: unknown): never => {
        if (isForeignKeyViolation(error)) throw conflictError('hasCodes');
        throw error;
      });
    if (!deleted.length) throw notFoundError('notFound');
  }

  private async findCode(partnerId: string, couponId: string) {
    const [found] = await this.db
      .select({
        coupon,
        disabledAt: partnerCode.disabledAt,
        isTreat: partnerCode.isTreat,
      })
      .from(partnerCode)
      .innerJoin(coupon, eq(coupon.id, partnerCode.couponId))
      .where(
        and(
          eq(partnerCode.partnerId, partnerId),
          eq(partnerCode.couponId, couponId),
        ),
      );
    if (!found) throw notFoundError('codeNotFound');

    return {
      ...found.coupon,
      disabledAt: found.disabledAt,
      isTreat: found.isTreat,
    };
  }

  // 結算、扣繳與固定金額的分潤方案都是 BRAND_CURRENCY
  private async assertBrandCurrency(
    applicableOrganizationIds: string[] | null | undefined,
  ): Promise<void> {
    const currencies = await findOrganizationCurrencies(
      this.db,
      applicableOrganizationIds,
    );
    if (currencies.some((currency) => currency !== BRAND_CURRENCY))
      throw badRequestError('currencyUnsupported');
  }

  async createCode(
    partnerId: string,
    { isTreat = false, ...dto }: CreatePartnerCodeDto,
  ): Promise<PartnerCodeDto> {
    await this.findOne(partnerId);
    const values = await this.couponsService.toCreateValues({
      ...dto,
      ...(isTreat && TREAT_LIMITS),
    });
    await this.assertBrandCurrency(values.applicableOrganizationIds);

    await this.db.transaction(async (tx) => {
      await tx
        .insert(coupon)
        .values({ ...values, issueTrigger: 'partner', perUserLimit: 1 })
        .catch(rethrowCodeExists);
      await tx.insert(partnerCode).values({
        couponId: values.id,
        isTreat,
        partnerId,
      });
    });

    return this.findCode(partnerId, values.id);
  }

  async updateCode(
    partnerId: string,
    couponId: string,
    { isDisabled, ...dto }: UpdatePartnerCodeDto,
  ): Promise<PartnerCodeDto> {
    const { disabledAt, isTreat, ...found } = await this.findCode(
      partnerId,
      couponId,
    );
    const values = await this.couponsService.toUpdateValues(found, {
      ...dto,
      ...(isTreat && TREAT_LIMITS),
    });
    if (values.applicableOrganizationIds !== undefined)
      await this.assertBrandCurrency(values.applicableOrganizationIds);

    await this.db.transaction(async (tx) => {
      await tx
        .update(coupon)
        .set(values)
        .where(eq(coupon.id, couponId))
        .catch(rethrowCodeExists);
      if (isDisabled !== undefined && isDisabled !== (disabledAt !== null))
        await tx
          .update(partnerCode)
          .set({
            disabledAt: isDisabled ? new Date() : null,
            updatedAt: new Date(),
          })
          .where(eq(partnerCode.couponId, couponId));
    });

    return this.findCode(partnerId, couponId);
  }

  async removeCode(partnerId: string, couponId: string): Promise<void> {
    await this.findCode(partnerId, couponId);
    await this.couponsService.remove(couponId);
  }
}
