import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';

import {
  handbookDraft,
  handbookVersion,
  staffReadReceipt,
  type HandbookSection,
} from '../db/schema/bulletin.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  badRequestError,
  conflictError,
  notFoundError,
} from './bulletin-errors.js';
import { DEFAULT_HANDBOOK_SECTIONS } from './default-handbook.js';
import type {
  HandbookDraftDto,
  HandbookDto,
  HandbookVersionDto,
  PublishHandbookDto,
  UpdateHandbookDraftDto,
} from './dto/handbook.dto.js';
import type { StaffReadersDto } from './dto/reader.dto.js';
import { handbookChanges, isSameHandbook } from './handbook-changes.js';
import { findStoreStaff, type Reader } from './store-staff.js';

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

@Injectable()
export class HandbookService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findCurrent(
    organizationId: string,
    userId: string,
  ): Promise<HandbookDto | null> {
    const [current, requiredVersion, [lastRead], staff] = await Promise.all([
      this.latest(this.db),
      this.requiredVersion(),
      this.db
        .select({
          version: handbookVersion.version,
          sections: handbookVersion.sections,
          readAt: staffReadReceipt.readAt,
        })
        .from(staffReadReceipt)
        .innerJoin(
          handbookVersion,
          eq(handbookVersion.id, staffReadReceipt.handbookVersionId),
        )
        .where(eq(staffReadReceipt.userId, userId))
        .orderBy(desc(handbookVersion.version))
        .limit(1),
      findStoreStaff(this.db, organizationId),
    ]);
    if (!current) return null;

    return {
      version: current.version,
      sections: current.sections,
      publishedAt: current.publishedAt,
      needsRead:
        staff.some((person) => person.userId === userId) &&
        (lastRead?.version ?? 0) < requiredVersion,
      readVersion: lastRead?.version ?? null,
      readAt: lastRead?.readAt ?? null,
      changes: lastRead
        ? handbookChanges(lastRead.sections, current.sections)
        : [],
    };
  }

  async markRead(
    organizationId: string,
    version: number,
    reader: Reader,
  ): Promise<void> {
    const [current, staff] = await Promise.all([
      this.latest(this.db),
      findStoreStaff(this.db, organizationId),
    ]);
    if (!current || !staff.some(({ userId }) => userId === reader.id))
      throw notFoundError('handbookNotFound');
    if (current.version !== version) throw conflictError('handbookChanged');

    await this.db
      .insert(staffReadReceipt)
      .values({
        id: randomUUID(),
        userId: reader.id,
        userName: reader.name,
        userEmail: reader.email,
        handbookVersionId: current.id,
      })
      .onConflictDoNothing();
  }

  async findReaders(organizationId: string): Promise<StaffReadersDto> {
    const [staff, requiredVersion] = await Promise.all([
      findStoreStaff(this.db, organizationId),
      this.requiredVersion(),
    ]);
    const receipts = staff.length
      ? await this.db
          .select({
            userId: staffReadReceipt.userId,
            readAt: sql<Date>`max(${staffReadReceipt.readAt})`.mapWith(
              staffReadReceipt.readAt,
            ),
          })
          .from(staffReadReceipt)
          .innerJoin(
            handbookVersion,
            eq(handbookVersion.id, staffReadReceipt.handbookVersionId),
          )
          .where(
            and(
              isNotNull(staffReadReceipt.userId),
              gte(handbookVersion.version, requiredVersion),
              inArray(
                staffReadReceipt.userId,
                staff.map(({ userId }) => userId),
              ),
            ),
          )
          .groupBy(staffReadReceipt.userId)
      : [];
    const readAtByUser = new Map(
      receipts.map(({ userId, readAt }) => [userId, readAt]),
    );
    const people = staff.map(({ userId, name, email }) => ({
      name,
      email,
      readAt: readAtByUser.get(userId) ?? null,
    }));

    return {
      read: people.filter(({ readAt }) => readAt),
      unread: people.filter(({ readAt }) => !readAt),
    };
  }

  async findDraft(): Promise<HandbookDraftDto> {
    const [[draft], current] = await Promise.all([
      this.db.select().from(handbookDraft),
      this.latest(this.db),
    ]);
    const sections =
      draft?.sections ?? current?.sections ?? DEFAULT_HANDBOOK_SECTIONS;

    return {
      sections,
      updatedAt: draft?.updatedAt ?? null,
      updatedByName: draft?.updatedByName ?? null,
      updatedByEmail: draft?.updatedByEmail ?? null,
      publishedVersion: current?.version ?? null,
      changes: current ? handbookChanges(current.sections, sections) : [],
      publishable: !current || !isSameHandbook(current.sections, sections),
    };
  }

  async saveDraft(
    { expectedUpdatedAt, sections }: UpdateHandbookDraftDto,
    editor: Reader,
  ): Promise<HandbookDraftDto> {
    await this.db.transaction(async (tx) => {
      const existing = await this.lockDraft(tx, expectedUpdatedAt);
      const knownIds = new Set(existing.map(({ id }) => id));
      if (sections.some(({ id }) => id && !knownIds.has(id)))
        throw badRequestError('handbookSectionNotFound');

      const draft = {
        sections: sections.map(({ id = randomUUID(), title, content }) => ({
          id,
          title,
          content,
        })),
        updatedBy: editor.id,
        updatedByName: editor.name,
        updatedByEmail: editor.email,
        updatedAt: new Date(),
      };
      await tx
        .insert(handbookDraft)
        .values(draft)
        .onConflictDoUpdate({ target: handbookDraft.id, set: draft });
    });

    return this.findDraft();
  }

  async publish(
    { expectedUpdatedAt, requiresRead }: PublishHandbookDto,
    publisher: Reader,
  ): Promise<HandbookDraftDto> {
    await this.db.transaction(async (tx) => {
      const sections = await this.lockDraft(tx, expectedUpdatedAt);
      const current = await this.latest(tx);
      if (current && isSameHandbook(current.sections, sections))
        throw badRequestError('handbookUnchanged');

      await tx.insert(handbookVersion).values({
        id: randomUUID(),
        version: (current?.version ?? 0) + 1,
        sections,
        requiresRead: !current || requiresRead,
        publishedBy: publisher.id,
        publishedByName: publisher.name,
        publishedByEmail: publisher.email,
      });
    });

    return this.findDraft();
  }

  async findVersions(): Promise<HandbookVersionDto[]> {
    const rows = await this.db
      .select()
      .from(handbookVersion)
      .orderBy(desc(handbookVersion.version));

    return rows.map((row, index) => ({
      version: row.version,
      requiresRead: row.requiresRead,
      publishedAt: row.publishedAt,
      publishedByName: row.publishedByName,
      publishedByEmail: row.publishedByEmail,
      changes: rows[index + 1]
        ? handbookChanges(rows[index + 1].sections, row.sections)
        : [],
    }));
  }

  private async latest(db: Pick<DrizzleDB, 'select'>) {
    const [row] = await db
      .select()
      .from(handbookVersion)
      .orderBy(desc(handbookVersion.version))
      .limit(1);

    return row as typeof row | undefined;
  }

  private async requiredVersion(): Promise<number> {
    const [row] = await this.db
      .select({ version: handbookVersion.version })
      .from(handbookVersion)
      .where(eq(handbookVersion.requiresRead, true))
      .orderBy(desc(handbookVersion.version))
      .limit(1);

    return row?.version ?? 0;
  }

  private async lockDraft(
    tx: Tx,
    expectedUpdatedAt: string | null | undefined,
  ): Promise<HandbookSection[]> {
    // 還沒有草稿列可以鎖時，兩人同時存也要分得出先後
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('handbook_draft'))`,
    );
    const [draft] = await tx.select().from(handbookDraft);
    const expected = expectedUpdatedAt ? Date.parse(expectedUpdatedAt) : null;
    if ((draft?.updatedAt.getTime() ?? null) !== expected)
      throw conflictError('handbookDraftModified');

    return (
      draft?.sections ??
      (await this.latest(tx))?.sections ??
      DEFAULT_HANDBOOK_SECTIONS
    );
  }
}
