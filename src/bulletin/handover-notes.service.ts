import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { and, count, desc, eq, isNotNull, isNull } from 'drizzle-orm';

import { handoverNote } from '../db/schema/bulletin.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import { notFoundError } from './bulletin-errors.js';
import type {
  CreateHandoverNoteDto,
  HandoverNoteDto,
  HandoverNoteListResponseDto,
  HandoverNoteQueryDto,
} from './dto/handover-note.dto.js';
import type { Reader } from './store-staff.js';

interface Viewer {
  userId: string;
  canDeleteAny: boolean;
}

const toDto = (
  row: typeof handoverNote.$inferSelect,
  { userId, canDeleteAny }: Viewer,
): HandoverNoteDto => ({
  id: row.id,
  content: row.content,
  createdByName: row.createdByName,
  createdByEmail: row.createdByEmail,
  createdAt: row.createdAt,
  resolvedByName: row.resolvedByName,
  resolvedByEmail: row.resolvedByEmail,
  resolvedAt: row.resolvedAt,
  canDelete: canDeleteAny || row.createdBy === userId,
});

@Injectable()
export class HandoverNotesService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    { limit = 10, offset = 0, resolved }: HandoverNoteQueryDto,
    viewer: Viewer,
  ): Promise<HandoverNoteListResponseDto> {
    const where = and(
      eq(handoverNote.organizationId, organizationId),
      resolved === undefined
        ? undefined
        : resolved
          ? isNotNull(handoverNote.resolvedAt)
          : isNull(handoverNote.resolvedAt),
    );
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select()
        .from(handoverNote)
        .where(where)
        .orderBy(desc(handoverNote.createdAt), desc(handoverNote.id))
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(handoverNote).where(where),
    ]);

    return { data: rows.map((row) => toDto(row, viewer)), total };
  }

  async create(
    organizationId: string,
    { content }: CreateHandoverNoteDto,
    author: Reader,
  ): Promise<HandoverNoteDto> {
    const [created] = await this.db
      .insert(handoverNote)
      .values({
        id: randomUUID(),
        organizationId,
        content,
        createdBy: author.id,
        createdByName: author.name,
        createdByEmail: author.email,
      })
      .returning();

    return toDto(created, { userId: author.id, canDeleteAny: false });
  }

  async setResolved(
    organizationId: string,
    id: string,
    resolved: boolean,
    actor: Reader,
  ): Promise<void> {
    const own = and(
      eq(handoverNote.organizationId, organizationId),
      eq(handoverNote.id, id),
    );
    // 兩個人先後按「已處理」時，保留實際處理的人與時間
    const updated = await this.db
      .update(handoverNote)
      .set(
        resolved
          ? {
              resolvedBy: actor.id,
              resolvedByName: actor.name,
              resolvedByEmail: actor.email,
              resolvedAt: new Date(),
            }
          : {
              resolvedBy: null,
              resolvedByName: null,
              resolvedByEmail: null,
              resolvedAt: null,
            },
      )
      .where(and(own, resolved ? isNull(handoverNote.resolvedAt) : undefined))
      .returning({ id: handoverNote.id });
    if (updated.length) return;

    const [existing] = await this.db
      .select({ id: handoverNote.id })
      .from(handoverNote)
      .where(own);
    if (!existing) throw notFoundError('handoverNoteNotFound');
  }

  async remove(
    organizationId: string,
    id: string,
    { userId, canDeleteAny }: Viewer,
  ): Promise<void> {
    const deleted = await this.db
      .delete(handoverNote)
      .where(
        and(
          eq(handoverNote.organizationId, organizationId),
          eq(handoverNote.id, id),
          canDeleteAny ? undefined : eq(handoverNote.createdBy, userId),
        ),
      )
      .returning({ id: handoverNote.id });
    if (!deleted.length) throw notFoundError('handoverNoteNotFound');
  }
}
