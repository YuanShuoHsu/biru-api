import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';
import QRCode from 'qrcode';

import { notBanned } from '../common/utils/users.js';
import {
  memberBarcode,
  memberBarcodeRedemption,
  tabletMemberGrant,
} from '../db/schema/member-barcodes.js';
import { organization } from '../db/schema/organizations.js';
import { tabletDevice } from '../db/schema/tablets.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  MEMBER_BARCODE_USED_EVENT,
  type MemberBarcodeUsedEvent,
} from '../events/member-barcode-used.event.js';
import { maskName } from '../leaderboards/leaderboard-identity.js';
import { memberGrantCartHash } from '../tablets/member-grant-cart.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import type {
  MemberBarcodeResponseDto,
  MemberBarcodeStatusResponseDto,
  RedeemMemberBarcodeDto,
  TabletMemberGrantResponseDto,
} from './dto/member-barcode.dto.js';
import { badRequestError } from './member-barcode-errors.js';
import {
  isMemberBarcodeExpired,
  issueMemberBarcode,
  newMemberCode,
  readMemberBarcode,
} from './member-barcode-token.js';

const GRANT_TTL_MS = 10 * 60 * 1000;

@Injectable()
export class MemberBarcodesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async issue(userId: string): Promise<MemberBarcodeResponseDto> {
    await this.db
      .insert(memberBarcode)
      .values({ userId, code: newMemberCode() })
      .onConflictDoNothing({ target: memberBarcode.userId });
    const [{ code }] = await this.db
      .select({ code: memberBarcode.code })
      .from(memberBarcode)
      .where(eq(memberBarcode.userId, userId));

    return this.toResponse(code);
  }

  async reset(userId: string): Promise<MemberBarcodeResponseDto> {
    const code = newMemberCode();
    await this.db
      .insert(memberBarcode)
      .values({ userId, code })
      .onConflictDoUpdate({
        target: memberBarcode.userId,
        set: { code, updatedAt: new Date() },
      });

    return this.toResponse(code);
  }

  private async toResponse(code: string): Promise<MemberBarcodeResponseDto> {
    const { expiresAt, issuedAt, nonce, token } = issueMemberBarcode(code);

    return {
      token,
      nonce,
      qrSvg: await QRCode.toString(token, { type: 'svg' }),
      expiresAt,
      serverTime: issuedAt,
    };
  }

  async status(
    userId: string,
    nonce: string,
  ): Promise<MemberBarcodeStatusResponseDto> {
    const [redemption] = await this.db
      .select({
        organizationName: organization.name,
        usedAt: memberBarcodeRedemption.createdAt,
      })
      .from(memberBarcodeRedemption)
      .innerJoin(
        tabletDevice,
        eq(tabletDevice.id, memberBarcodeRedemption.tabletDeviceId),
      )
      .innerJoin(organization, eq(organization.id, tabletDevice.organizationId))
      .where(
        and(
          eq(memberBarcodeRedemption.nonce, nonce),
          eq(memberBarcodeRedemption.userId, userId),
        ),
      );

    return redemption ?? { usedAt: null, organizationName: null };
  }

  async redeem(
    tablet: Pick<PairedTablet, 'id' | 'organizationName'>,
    { items, mode, token }: RedeemMemberBarcodeDto,
  ): Promise<TabletMemberGrantResponseDto> {
    const barcode = readMemberBarcode(token);
    if (!barcode) throw badRequestError('memberBarcodeInvalid');
    if (isMemberBarcodeExpired(barcode))
      throw badRequestError('memberBarcodeExpired');

    const { nonce } = barcode;
    const { grant, member } = await this.db.transaction(async (tx) => {
      const [member] = await tx
        .select({ id: user.id, name: user.name })
        .from(memberBarcode)
        .innerJoin(user, eq(user.id, memberBarcode.userId))
        .where(
          and(eq(memberBarcode.code, barcode.code), notBanned(new Date())),
        );
      if (!member) throw badRequestError('memberBarcodeInvalid');

      const [redeemed] = await tx
        .insert(memberBarcodeRedemption)
        .values({ nonce, userId: member.id, tabletDeviceId: tablet.id })
        .onConflictDoNothing()
        .returning({ nonce: memberBarcodeRedemption.nonce });
      if (!redeemed) throw badRequestError('memberBarcodeUsed');

      const [grant] = await tx
        .insert(tabletMemberGrant)
        .values({
          id: randomUUID(),
          tabletDeviceId: tablet.id,
          userId: member.id,
          cartHash: memberGrantCartHash({ items, mode }),
          expiresAt: new Date(Date.now() + GRANT_TTL_MS),
        })
        .returning({
          id: tabletMemberGrant.id,
          expiresAt: tabletMemberGrant.expiresAt,
        });

      return { grant, member };
    });

    this.eventEmitter.emit(MEMBER_BARCODE_USED_EVENT, {
      nonce,
      organizationName: tablet.organizationName,
      userId: member.id,
    } satisfies MemberBarcodeUsedEvent);

    return { ...grant, memberName: maskName(member.name) };
  }
}
