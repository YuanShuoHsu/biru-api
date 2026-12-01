import { Inject, Injectable } from '@nestjs/common';

import { and, asc, eq, ne } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

import { isUniqueViolation } from '../common/utils/pg-errors.js';
import { memberTier, type MemberTier } from '../db/schema/member-tiers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import type { CreateMemberTierDto } from './dto/create-member-tier.dto.js';
import type { UpdateMemberTierDto } from './dto/update-member-tier.dto.js';
import { conflictError, notFoundError } from './member-tier-errors.js';

const BASE_THRESHOLD = '0.00';

const rethrowThresholdTaken = (error: unknown): never => {
  if (isUniqueViolation(error)) throw conflictError('memberTierThresholdTaken');
  throw error;
};

@Injectable()
export class MemberTiersService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  findAll(): Promise<MemberTier[]> {
    return this.db.query.memberTier.findMany({
      orderBy: asc(memberTier.threshold),
    });
  }

  async create({ name, threshold }: CreateMemberTierDto): Promise<MemberTier> {
    const [created] = await this.db
      .insert(memberTier)
      .values({ id: uuidv4(), name, threshold: threshold.toFixed(2) })
      .returning()
      .catch(rethrowThresholdTaken);

    return created;
  }

  async update(
    memberTierId: string,
    { name, threshold }: UpdateMemberTierDto,
  ): Promise<MemberTier> {
    if (name === undefined && threshold === undefined) {
      const current = await this.db.query.memberTier.findFirst({
        where: eq(memberTier.id, memberTierId),
      });
      if (!current) throw notFoundError('memberTierNotFound');

      return current;
    }

    const [updated] = await this.db
      .update(memberTier)
      .set({ name, threshold: threshold?.toFixed(2) })
      .where(
        and(
          eq(memberTier.id, memberTierId),
          threshold === undefined || threshold === 0
            ? undefined
            : ne(memberTier.threshold, BASE_THRESHOLD),
        ),
      )
      .returning()
      .catch(rethrowThresholdTaken);
    if (!updated) await this.throwMissingOrBase(memberTierId);

    return updated;
  }

  async remove(memberTierId: string): Promise<void> {
    const deleted = await this.db
      .delete(memberTier)
      .where(
        and(
          eq(memberTier.id, memberTierId),
          ne(memberTier.threshold, BASE_THRESHOLD),
        ),
      )
      .returning({ id: memberTier.id });
    if (deleted.length === 0) await this.throwMissingOrBase(memberTierId);
  }

  private async throwMissingOrBase(memberTierId: string): Promise<never> {
    const exists = await this.db.query.memberTier.findFirst({
      columns: { id: true },
      where: eq(memberTier.id, memberTierId),
    });
    throw exists
      ? conflictError('memberTierBaseRequired')
      : notFoundError('memberTierNotFound');
  }
}
