import { Inject, Injectable } from '@nestjs/common';

import { asc, eq } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

import { isUniqueViolation } from '../common/utils/pg-errors.js';
import { memberTier, type MemberTier } from '../db/schema/member-tiers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import type { CreateMemberTierDto } from './dto/create-member-tier.dto.js';
import type { UpdateMemberTierDto } from './dto/update-member-tier.dto.js';
import { conflictError, notFoundError } from './member-tier-errors.js';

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
      .where(eq(memberTier.id, memberTierId))
      .returning()
      .catch(rethrowThresholdTaken);
    if (!updated) throw notFoundError('memberTierNotFound');

    return updated;
  }

  async remove(memberTierId: string): Promise<void> {
    const deleted = await this.db
      .delete(memberTier)
      .where(eq(memberTier.id, memberTierId))
      .returning({ id: memberTier.id });
    if (deleted.length === 0) throw notFoundError('memberTierNotFound');
  }
}
