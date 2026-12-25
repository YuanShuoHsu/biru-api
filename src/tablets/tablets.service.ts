import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { randomUUID } from 'node:crypto';

import { and, asc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import QRCode from 'qrcode';

import { isUniqueViolation, pgConstraint } from '../common/utils/pg-errors.js';
import { organization } from '../db/schema/organizations.js';
import { tabletDevice, tabletPairing } from '../db/schema/tablets.js';
import { findTableNumbers } from '../dining-tables/table-numbers.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  TABLET_REVOKED_EVENT,
  type TabletRevokedEvent,
} from '../events/tablet-revoked.event.js';
import { isSameToken } from '../orders/order-qr-token.js';

import type {
  TabletPairingPollResponseDto,
  TabletPairingResponseDto,
} from './dto/tablet-pairing.dto.js';
import type {
  CreateTabletDto,
  CurrentTabletResponseDto,
  TabletResponseDto,
} from './dto/tablet.dto.js';
import {
  hashSecret,
  normalizePairingCode,
  APPROVED_PAIRING_MIN_TTL_MS,
  PAIRING_POLL_INTERVAL_SECONDS,
  PAIRING_TTL_MS,
  pairingCode,
  randomSecret,
} from './tablet-credentials.js';
import { notFoundError } from './tablet-errors.js';

const MAX_CODE_ATTEMPTS = 5;

const columns = {
  id: tabletDevice.id,
  name: tabletDevice.name,
  purpose: tabletDevice.purpose,
  lastSeenAt: tabletDevice.lastSeenAt,
  revokedAt: tabletDevice.revokedAt,
  claimed: sql<boolean>`${tabletDevice.credentialHash} is not null`,
  createdAt: tabletDevice.createdAt,
  updatedAt: tabletDevice.updatedAt,
};

export type PairedTablet = Omit<
  CurrentTabletResponseDto,
  'socketToken' | 'tableNumbers'
> & {
  organizationId: string;
};

export type TabletPairingPoll = {
  credential: string | null;
  response: TabletPairingPollResponseDto;
};

@Injectable()
export class TabletsService {
  private readonly adminUrl: string;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
  ) {
    this.adminUrl = configService.getOrThrow<string>('NEXT_ADMIN_URL');
  }

  async createPairing(): Promise<TabletPairingResponseDto> {
    const id = randomUUID();
    const pollSecret = randomSecret();
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);

    for (let attempt = 1; ; attempt++) {
      const code = pairingCode();
      try {
        await this.db.insert(tabletPairing).values({
          id,
          codeHash: hashSecret(code),
          pollSecretHash: hashSecret(pollSecret),
          expiresAt,
        });
      } catch (error) {
        if (
          attempt < MAX_CODE_ATTEMPTS &&
          isUniqueViolation(error) &&
          pgConstraint(error) === 'tabletPairing_codeHash_idx'
        )
          continue;
        throw error;
      }

      const url = new URL('/tablets', this.adminUrl);
      url.searchParams.set('code', code);

      return {
        id,
        code,
        pollSecret,
        expiresAt,
        interval: PAIRING_POLL_INTERVAL_SECONDS,
        qrSvg: await QRCode.toString(url.href, { type: 'svg' }),
      };
    }
  }

  approve(
    organizationId: string,
    userId: string,
    { code, name, purpose }: CreateTabletDto,
  ): Promise<TabletResponseDto> {
    return this.db.transaction(async (tx) => {
      const [pairing] = await tx
        .select({ id: tabletPairing.id, expiresAt: tabletPairing.expiresAt })
        .from(tabletPairing)
        .where(
          and(
            eq(tabletPairing.codeHash, hashSecret(normalizePairingCode(code))),
            isNull(tabletPairing.tabletDeviceId),
            gt(tabletPairing.expiresAt, new Date()),
          ),
        )
        .for('update');
      if (!pairing) throw notFoundError('tabletPairingCodeInvalid');

      const [device] = await tx
        .insert(tabletDevice)
        .values({
          id: randomUUID(),
          organizationId,
          purpose,
          name,
          createdBy: userId,
        })
        .returning(columns);
      await tx
        .update(tabletPairing)
        .set({
          tabletDeviceId: device.id,
          expiresAt: new Date(
            Math.max(
              pairing.expiresAt.getTime(),
              Date.now() + APPROVED_PAIRING_MIN_TTL_MS,
            ),
          ),
        })
        .where(eq(tabletPairing.id, pairing.id));

      return device;
    });
  }

  async poll(
    pairingId: string,
    pollSecret: string,
    previousCredential?: string,
  ): Promise<TabletPairingPoll> {
    const replacedTabletIds: string[] = [];
    const result = await this.db.transaction<TabletPairingPoll>(async (tx) => {
      const [pairing] = await tx
        .select({
          pollSecretHash: tabletPairing.pollSecretHash,
          tabletDeviceId: tabletPairing.tabletDeviceId,
        })
        .from(tabletPairing)
        .where(
          and(
            eq(tabletPairing.id, pairingId),
            gt(tabletPairing.expiresAt, new Date()),
          ),
        )
        .for('update');
      if (
        !pairing ||
        !isSameToken(pairing.pollSecretHash, hashSecret(pollSecret))
      )
        throw notFoundError('tabletPairingNotFound');
      if (!pairing.tabletDeviceId)
        return { credential: null, response: { status: 'pending' } };

      const [device] = await tx
        .select({
          organizationSlug: organization.slug,
          purpose: tabletDevice.purpose,
          name: tabletDevice.name,
        })
        .from(tabletDevice)
        .innerJoin(
          organization,
          eq(organization.id, tabletDevice.organizationId),
        )
        .where(
          and(
            eq(tabletDevice.id, pairing.tabletDeviceId),
            isNull(tabletDevice.revokedAt),
          ),
        );
      if (!device) throw notFoundError('tabletPairingNotFound');

      const credential = randomSecret();
      await tx
        .update(tabletDevice)
        .set({
          credentialHash: hashSecret(credential),
          lastSeenAt: new Date(),
        })
        .where(eq(tabletDevice.id, pairing.tabletDeviceId));
      await tx.delete(tabletPairing).where(eq(tabletPairing.id, pairingId));
      if (previousCredential) {
        const replaced = await tx
          .update(tabletDevice)
          .set({ revokedAt: new Date(), credentialHash: null })
          .where(
            and(
              eq(tabletDevice.credentialHash, hashSecret(previousCredential)),
              ne(tabletDevice.id, pairing.tabletDeviceId),
              isNull(tabletDevice.revokedAt),
            ),
          )
          .returning({ id: tabletDevice.id });
        replacedTabletIds.push(...replaced.map(({ id }) => id));
      }

      return { credential, response: { status: 'approved', ...device } };
    });

    replacedTabletIds.forEach((tabletId) => this.emitRevoked(tabletId));
    return result;
  }

  findAll(organizationId: string): Promise<TabletResponseDto[]> {
    return this.db
      .select(columns)
      .from(tabletDevice)
      .where(
        and(
          eq(tabletDevice.organizationId, organizationId),
          isNull(tabletDevice.revokedAt),
        ),
      )
      .orderBy(asc(tabletDevice.createdAt), asc(tabletDevice.id));
  }

  async revoke(organizationId: string, tabletId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .select({ id: tabletPairing.id })
        .from(tabletPairing)
        .where(eq(tabletPairing.tabletDeviceId, tabletId))
        .for('update');
      const [device] = await tx
        .update(tabletDevice)
        .set({ revokedAt: new Date(), credentialHash: null })
        .where(
          and(
            eq(tabletDevice.id, tabletId),
            eq(tabletDevice.organizationId, organizationId),
            isNull(tabletDevice.revokedAt),
          ),
        )
        .returning({ id: tabletDevice.id });
      if (!device) throw notFoundError('tabletNotFound');

      await tx
        .delete(tabletPairing)
        .where(eq(tabletPairing.tabletDeviceId, tabletId));
    });

    this.emitRevoked(tabletId);
  }

  async isActive(tabletId: string): Promise<boolean> {
    const [device] = await this.db
      .select({ id: tabletDevice.id })
      .from(tabletDevice)
      .where(
        and(eq(tabletDevice.id, tabletId), isNull(tabletDevice.revokedAt)),
      );

    return !!device;
  }

  private emitRevoked(tabletId: string) {
    this.eventEmitter.emit(TABLET_REVOKED_EVENT, {
      tabletId,
    } satisfies TabletRevokedEvent);
  }

  async findByCredential(credential: unknown): Promise<PairedTablet | null> {
    if (typeof credential !== 'string' || !credential) return null;

    const [device] = await this.db
      .select({
        id: tabletDevice.id,
        name: tabletDevice.name,
        purpose: tabletDevice.purpose,
        organizationId: tabletDevice.organizationId,
        organizationSlug: organization.slug,
        organizationName: organization.name,
        dineInTableCount: organization.dineInTableCount,
      })
      .from(tabletDevice)
      .innerJoin(organization, eq(organization.id, tabletDevice.organizationId))
      .where(
        and(
          eq(tabletDevice.credentialHash, hashSecret(credential)),
          isNull(tabletDevice.revokedAt),
        ),
      );

    return device ?? null;
  }

  findTableNumbers(organizationId: string): Promise<number[]> {
    return findTableNumbers(this.db, organizationId);
  }

  async touch(tabletId: string): Promise<void> {
    await this.db
      .update(tabletDevice)
      .set({ lastSeenAt: new Date() })
      .where(eq(tabletDevice.id, tabletId));
  }
}
