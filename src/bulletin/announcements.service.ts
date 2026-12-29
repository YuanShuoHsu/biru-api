import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  type SQL,
} from 'drizzle-orm';

import { platformDateString } from '../common/constants/timezone.js';
import { announcement, staffReadReceipt } from '../db/schema/bulletin.js';
import { team } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  badRequestError,
  conflictError,
  notFoundError,
} from './bulletin-errors.js';
import type {
  AnnouncementIdDto,
  AnnouncementListResponseDto,
  AnnouncementQueryDto,
  AnnouncementStatus,
  CreateAnnouncementDto,
  MyAnnouncementDto,
  UpdateAnnouncementDto,
} from './dto/announcement.dto.js';
import type { StaffReadersDto } from './dto/reader.dto.js';
import { findStoreStaff, type Reader, type StoreStaff } from './store-staff.js';

type AnnouncementRow = typeof announcement.$inferSelect;

const audienceOf = (
  staff: StoreStaff[],
  { createdBy, teamIds }: Pick<AnnouncementRow, 'createdBy' | 'teamIds'>,
) =>
  staff.filter(
    ({ userId, teamIds: ownTeamIds }) =>
      userId !== createdBy &&
      (!teamIds.length || ownTeamIds.some((id) => teamIds.includes(id))),
  );

const statusOf = (
  { startsOn, endsOn }: Pick<AnnouncementRow, 'startsOn' | 'endsOn'>,
  today: string,
): AnnouncementStatus => {
  if (startsOn > today) return 'scheduled';

  return endsOn && endsOn < today ? 'ended' : 'active';
};

const summaryOf = (row: AnnouncementRow) => ({
  id: row.id,
  isBrandWide: row.organizationId === null,
  title: row.title,
  content: row.content,
  startsOn: row.startsOn,
  endsOn: row.endsOn,
  requiresRead: row.requiresRead,
  version: row.version,
  createdByName: row.createdByName,
  createdByEmail: row.createdByEmail,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const assertPeriod = ({
  startsOn,
  endsOn,
  requiresRead,
}: Pick<AnnouncementRow, 'startsOn' | 'endsOn' | 'requiresRead'>) => {
  if (endsOn && endsOn < startsOn)
    throw badRequestError('announcementInvalidPeriod');
  if (!requiresRead && !endsOn)
    throw badRequestError('announcementEndRequired');
};

@Injectable()
export class AnnouncementsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findMine(
    organizationId: string,
    userId: string,
  ): Promise<MyAnnouncementDto[]> {
    const today = platformDateString(new Date());
    const [staff, rows] = await Promise.all([
      findStoreStaff(this.db, organizationId),
      this.db
        .select()
        .from(announcement)
        .where(
          and(
            this.visibleIn(organizationId),
            lte(announcement.startsOn, today),
            or(isNull(announcement.endsOn), gte(announcement.endsOn, today)),
          ),
        )
        .orderBy(desc(announcement.startsOn), desc(announcement.createdAt)),
    ]);
    const mine = rows.filter((row) =>
      audienceOf(staff, row).some((person) => person.userId === userId),
    );
    const receipts = mine.length
      ? await this.db
          .select()
          .from(staffReadReceipt)
          .where(
            and(
              eq(staffReadReceipt.userId, userId),
              inArray(
                staffReadReceipt.announcementId,
                mine.map(({ id }) => id),
              ),
            ),
          )
      : [];

    return mine.map((row) => ({
      ...summaryOf(row),
      readAt:
        receipts.find(
          ({ announcementId, announcementVersion }) =>
            announcementId === row.id && announcementVersion === row.version,
        )?.readAt ?? null,
    }));
  }

  async findAll(
    organizationId: string,
    { limit = 10, offset = 0 }: AnnouncementQueryDto,
  ): Promise<AnnouncementListResponseDto> {
    const where = this.visibleIn(organizationId);
    const [staff, teams, rows, [{ total }]] = await Promise.all([
      findStoreStaff(this.db, organizationId),
      this.db
        .select({ id: team.id, name: team.name })
        .from(team)
        .where(eq(team.organizationId, organizationId))
        .orderBy(team.name),
      this.db
        .select()
        .from(announcement)
        .where(where)
        .orderBy(
          desc(announcement.startsOn),
          desc(announcement.createdAt),
          desc(announcement.id),
        )
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(announcement).where(where),
    ]);
    const receipts = rows.length
      ? await this.db
          .select()
          .from(staffReadReceipt)
          .where(
            inArray(
              staffReadReceipt.announcementId,
              rows.map(({ id }) => id),
            ),
          )
      : [];
    const today = platformDateString(new Date());

    return {
      data: rows.map((row) => {
        const audience = audienceOf(staff, row);

        return {
          ...summaryOf(row),
          teamIds: row.teamIds,
          teams: teams.filter(({ id }) => row.teamIds.includes(id)),
          status: statusOf(row, today),
          audienceCount: audience.length,
          readCount: audience.filter(({ userId }) =>
            receipts.some(
              (receipt) =>
                receipt.userId === userId &&
                receipt.announcementId === row.id &&
                receipt.announcementVersion === row.version,
            ),
          ).length,
        };
      }),
      total,
    };
  }

  async findReaders(
    organizationId: string,
    id: string,
  ): Promise<StaffReadersDto> {
    const [row] = await this.db
      .select()
      .from(announcement)
      .where(and(eq(announcement.id, id), this.visibleIn(organizationId)));
    if (!row) throw notFoundError('announcementNotFound');

    const [staff, receipts] = await Promise.all([
      findStoreStaff(this.db, organizationId),
      this.db
        .select()
        .from(staffReadReceipt)
        .where(
          and(
            eq(staffReadReceipt.announcementId, id),
            eq(staffReadReceipt.announcementVersion, row.version),
          ),
        )
        .orderBy(staffReadReceipt.readAt),
    ]);
    const audience = audienceOf(staff, row);
    const readerIds = new Set(receipts.map(({ userId }) => userId));

    return {
      read: receipts
        .filter(
          ({ userId }) =>
            // 發給所有門市的公告，別店員工的已讀不該出現在本店名單
            row.organizationId !== null ||
            audience.some((person) => person.userId === userId),
        )
        .map(({ userName, userEmail, readAt }) => ({
          name: userName,
          email: userEmail,
          readAt,
        })),
      unread: audience
        .filter(({ userId }) => !readerIds.has(userId))
        .map(({ name, email }) => ({ name, email, readAt: null })),
    };
  }

  async create(
    organizationId: string | null,
    { teamIds = [], endsOn = null, ...dto }: CreateAnnouncementDto,
    author: Reader,
  ): Promise<AnnouncementIdDto> {
    assertPeriod({ ...dto, endsOn });
    await this.assertTeams(organizationId, teamIds);

    const id = randomUUID();
    await this.db.insert(announcement).values({
      ...dto,
      id,
      organizationId,
      teamIds,
      endsOn,
      createdBy: author.id,
      createdByName: author.name,
      createdByEmail: author.email,
    });

    return { id };
  }

  async update(
    organizationId: string | null,
    id: string,
    { requestReread = false, ...dto }: UpdateAnnouncementDto,
  ): Promise<AnnouncementIdDto> {
    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(announcement)
        .where(this.ownedBy(organizationId, id))
        .for('update');
      if (!existing) throw notFoundError('announcementNotFound');

      assertPeriod({
        startsOn: dto.startsOn ?? existing.startsOn,
        endsOn: dto.endsOn === undefined ? existing.endsOn : dto.endsOn,
        requiresRead: dto.requiresRead ?? existing.requiresRead,
      });
      // 沿用之前選的組別時不檢查，組別之後被刪除的公告才改得了
      await this.assertTeams(
        organizationId,
        (dto.teamIds ?? []).filter(
          (teamId) => !existing.teamIds.includes(teamId),
        ),
      );

      await tx
        .update(announcement)
        .set({
          ...dto,
          version: existing.version + (requestReread ? 1 : 0),
          updatedAt: new Date(),
        })
        .where(eq(announcement.id, id));
    });

    return { id };
  }

  async remove(organizationId: string | null, id: string): Promise<void> {
    const deleted = await this.db
      .delete(announcement)
      .where(this.ownedBy(organizationId, id))
      .returning({ id: announcement.id });
    if (!deleted.length) throw notFoundError('announcementNotFound');
  }

  async markRead(
    organizationId: string,
    id: string,
    version: number,
    reader: Reader,
  ): Promise<void> {
    const found = (await this.findMine(organizationId, reader.id)).find(
      (item) => item.id === id,
    );
    if (!found?.requiresRead) throw notFoundError('announcementNotFound');
    if (found.version !== version) throw conflictError('announcementChanged');

    await this.db
      .insert(staffReadReceipt)
      .values({
        id: randomUUID(),
        userId: reader.id,
        userName: reader.name,
        userEmail: reader.email,
        announcementId: id,
        announcementVersion: version,
      })
      .onConflictDoNothing();
  }

  private visibleIn(organizationId: string): SQL | undefined {
    return or(
      eq(announcement.organizationId, organizationId),
      isNull(announcement.organizationId),
    );
  }

  private ownedBy(organizationId: string | null, id: string) {
    return and(
      eq(announcement.id, id),
      organizationId === null
        ? isNull(announcement.organizationId)
        : eq(announcement.organizationId, organizationId),
    );
  }

  private async assertTeams(
    organizationId: string | null,
    teamIds: string[],
  ): Promise<void> {
    if (!teamIds.length) return;

    const found = organizationId
      ? await this.db
          .select({ id: team.id })
          .from(team)
          .where(
            and(
              eq(team.organizationId, organizationId),
              inArray(team.id, teamIds),
            ),
          )
      : [];
    if (found.length !== new Set(teamIds).size)
      throw badRequestError('announcementTeamNotFound');
  }
}
