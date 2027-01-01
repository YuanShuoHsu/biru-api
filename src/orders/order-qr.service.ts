import { Inject, Injectable } from '@nestjs/common';

import { and, eq, isNotNull, or, sql } from 'drizzle-orm';

import {
  organization,
  organizationQrSecret,
  organizationSlugHistory,
} from '../db/schema/organizations.js';
import type { OrderMode } from '../db/schema/orders.js';
import { findTableNumbers } from '../dining-tables/table-numbers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import {
  assertDriveThruAvailable,
  isDriveThruUnavailable,
} from './drive-thru.js';
import type {
  OrderQrQueryDto,
  OrderQrSecretResponseDto,
} from './dto/order-qr.dto.js';
import {
  dineInTableToken,
  isValidQrToken,
  issueOrderQrSession,
  newQrSecret,
  orderModeToken,
  verifyOrderQrSession,
  type ModeTokenOrderMode,
} from './order-qr-token.js';
import { organizationNotFoundError } from '../common/utils/organizations.js';
import { badRequestError, notFoundError } from './order-errors.js';

@Injectable()
export class OrderQrService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private async getOrgBySlug(slug: string) {
    const [org] = await this.db
      .select({
        driveThruEnabled: organization.driveThruEnabled,
        id: organization.id,
        secret: organizationQrSecret.secret,
      })
      .from(organization)
      .innerJoin(
        organizationQrSecret,
        eq(organizationQrSecret.organizationId, organization.id),
      )
      .where(eq(organization.slug, slug));
    if (!org) throw organizationNotFoundError();
    return org;
  }

  async secretOf(organizationId: string) {
    const row = await this.db.query.organizationQrSecret.findFirst({
      where: eq(organizationQrSecret.organizationId, organizationId),
      columns: { secret: true },
    });
    if (!row) throw organizationNotFoundError();
    return row.secret;
  }

  async getDineInTableToken(organizationSlug: string, tableNumber: number) {
    const org = await this.getOrgBySlug(organizationSlug);
    const tableNumbers = await findTableNumbers(this.db, org.id);
    if (!tableNumbers.includes(tableNumber))
      throw badRequestError('tableNumberOutOfRange');
    return { token: dineInTableToken(org.id, org.secret, tableNumber) };
  }

  async getOrderModeToken(organizationSlug: string, mode: ModeTokenOrderMode) {
    const org = await this.getOrgBySlug(organizationSlug);
    assertDriveThruAvailable(org, mode);
    return { token: orderModeToken(org.id, org.secret, mode) };
  }

  // 已印出的 QR code 不會重印，店家改 slug 後舊網址仍要換得到
  async findBySlugOrHistory(organizationSlug: string) {
    const [org] = await this.db
      .select({
        driveThruEnabled: organization.driveThruEnabled,
        id: organization.id,
        secret: organizationQrSecret.secret,
        slug: organization.slug,
      })
      .from(organization)
      .innerJoin(
        organizationQrSecret,
        eq(organizationQrSecret.organizationId, organization.id),
      )
      .leftJoin(
        organizationSlugHistory,
        eq(organizationSlugHistory.organizationId, organization.id),
      )
      .where(
        or(
          eq(organization.slug, organizationSlug),
          eq(organizationSlugHistory.slug, organizationSlug),
        ),
      )
      .limit(1);
    return org ?? null;
  }

  async scan(
    organizationSlug: string,
    { mode, modeToken, tableNumber, tableToken }: OrderQrQueryDto,
  ) {
    const org = await this.findBySlugOrHistory(organizationSlug);
    if (!org) return null;

    const token = mode === 'dineIn' ? tableToken : modeToken;

    return {
      issued:
        token &&
        !isDriveThruUnavailable(org, mode) &&
        isValidQrToken(org.id, org.secret, mode, tableNumber, token) &&
        (mode !== 'dineIn' ||
          (await findTableNumbers(this.db, org.id)).includes(tableNumber!))
          ? issueOrderQrSession(
              org.id,
              org.secret,
              mode,
              mode === 'dineIn' ? tableNumber! : null,
            )
          : null,
      slug: org.slug,
    };
  }

  async renewSession(
    organizationSlug: string,
    value: string | undefined,
    mode: OrderMode,
  ) {
    const org = await this.getOrgBySlug(organizationSlug);
    const session = verifyOrderQrSession(org.id, org.secret, value);
    if (session?.mode !== mode) return null;

    return issueOrderQrSession(
      org.id,
      org.secret,
      session.mode,
      session.tableNumber,
    );
  }

  async findSession(organizationSlug: string, value: string | undefined) {
    const org = await this.getOrgBySlug(organizationSlug);
    const session = verifyOrderQrSession(org.id, org.secret, value);
    if (!session || isDriveThruUnavailable(org, session.mode))
      throw notFoundError('orderQrSessionNotFound');
    return session;
  }

  async getSecretStatus(
    organizationSlug: string,
  ): Promise<OrderQrSecretResponseDto> {
    const org = await this.getOrgBySlug(organizationSlug);
    const row = await this.db.query.organizationQrSecret.findFirst({
      where: eq(organizationQrSecret.organizationId, org.id),
      columns: { previousSecret: true, rotatedAt: true },
    });
    return {
      restorable: !!row?.previousSecret,
      rotatedAt: row?.rotatedAt ?? null,
    };
  }

  async rotateSecret(organizationSlug: string) {
    const org = await this.getOrgBySlug(organizationSlug);
    await this.db
      .update(organizationQrSecret)
      .set({
        previousSecret: sql`${organizationQrSecret.secret}`,
        rotatedAt: new Date(),
        secret: newQrSecret(),
      })
      .where(eq(organizationQrSecret.organizationId, org.id));
    return this.getSecretStatus(organizationSlug);
  }

  async restoreSecret(organizationSlug: string) {
    const org = await this.getOrgBySlug(organizationSlug);
    const [restored] = await this.db
      .update(organizationQrSecret)
      .set({
        previousSecret: sql`${organizationQrSecret.secret}`,
        rotatedAt: new Date(),
        secret: sql`${organizationQrSecret.previousSecret}`,
      })
      .where(
        and(
          eq(organizationQrSecret.organizationId, org.id),
          isNotNull(organizationQrSecret.previousSecret),
        ),
      )
      .returning({ organizationId: organizationQrSecret.organizationId });
    if (!restored) throw notFoundError('orderQrSecretNeverRotated');
    return this.getSecretStatus(organizationSlug);
  }
}
