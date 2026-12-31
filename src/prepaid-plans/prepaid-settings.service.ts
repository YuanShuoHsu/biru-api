import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';

import { organization } from '../db/schema/organizations.js';
import {
  PREPAID_SETTING_ID,
  prepaidSetting,
} from '../db/schema/prepaid-plans.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';
import { findPaymentResolution } from '../ecpay/utils/find-payment-resolution.js';

import type {
  PrepaidSettingResponseDto,
  UpdatePrepaidSettingDto,
} from './dto/prepaid-setting.dto.js';
import { badRequestError } from './prepaid-plan-errors.js';
import { TICKET_CURRENCY } from './prepaid-redemptions.js';

@Injectable()
export class PrepaidSettingsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayTicketService: EcpayTicketService,
  ) {}

  private async findInvoiceOrganizationId(): Promise<string | null> {
    const found = await this.db.query.prepaidSetting.findFirst({
      columns: { invoiceOrganizationId: true },
    });

    return found?.invoiceOrganizationId ?? null;
  }

  private async canIssueInvoices(organizationId: string): Promise<boolean> {
    const found = await this.db.query.organization.findFirst({
      columns: { closedAt: true, currency: true },
      where: eq(organization.id, organizationId),
    });
    if (!found || found.closedAt || found.currency !== TICKET_CURRENCY)
      return false;

    // 電子票券以品牌特店發行，只能用品牌特店收到的款項
    const { source } = await findPaymentResolution(this.db, organizationId);

    return source === 'brand';
  }

  async findSeller(): Promise<{ id: string; slug: string } | null> {
    if (!this.ecpayTicketService.isAvailable) return null;

    const organizationId = await this.findInvoiceOrganizationId();
    if (!organizationId || !(await this.canIssueInvoices(organizationId)))
      return null;

    return (
      (await this.db.query.organization.findFirst({
        columns: { id: true, slug: true },
        where: eq(organization.id, organizationId),
      })) ?? null
    );
  }

  async get(): Promise<PrepaidSettingResponseDto> {
    const [invoiceOrganizationId, seller] = await Promise.all([
      this.findInvoiceOrganizationId(),
      this.findSeller(),
    ]);

    return { canSell: !!seller, invoiceOrganizationId };
  }

  async update({
    invoiceOrganizationId,
  }: UpdatePrepaidSettingDto): Promise<PrepaidSettingResponseDto> {
    if (
      invoiceOrganizationId &&
      !(await this.canIssueInvoices(invoiceOrganizationId))
    )
      throw badRequestError('invoiceOrganizationInvalid');

    await this.db
      .insert(prepaidSetting)
      .values({ id: PREPAID_SETTING_ID, invoiceOrganizationId })
      .onConflictDoUpdate({
        target: prepaidSetting.id,
        set: { invoiceOrganizationId, updatedAt: new Date() },
      });

    return this.get();
  }
}
