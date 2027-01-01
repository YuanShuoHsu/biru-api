import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lt,
  sql,
} from 'drizzle-orm';
import {
  Member,
  member,
  Organization,
  organization,
  OrganizationOperatingType,
  organizationOperatingType,
  organizationSlugHistory,
  organizationWifi,
} from '../db/schema/organizations.js';
import { order } from '../db/schema/orders.js';
import { reservation } from '../db/schema/reservations.js';
import { user } from '../db/schema/users.js';
import {
  WAITLIST_ACTIVE_STATUSES,
  waitlistTicket,
} from '../db/schema/waitlist.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import { getDeletableOrganizationIds } from '../auth/deletion-guards.js';
import { isAuthorized } from '../auth/permissions.js';

import {
  PICKUP_ADVANCE_DAYS,
  PICKUP_RULES,
} from '../common/constants/pickup.js';
import {
  DAY_MS,
  platformMidnight,
  STORE_UTC_OFFSET,
} from '../common/constants/timezone.js';
import type { StatsBucketQueryDto } from '../common/dto/stats-bucket-query.dto.js';
import { accessForbiddenError } from '../common/utils/access-forbidden-error.js';
import {
  organizationHasOpenWorkError,
  organizationReadOnlyError,
} from '../common/utils/organization-closure.js';
import { isComingSoon } from '../common/utils/organization-opening.js';
import {
  findSpecialHours,
  findSpecialHoursByOrganization,
  lockOrganization,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import {
  getStatsWindow,
  utcTimestampParam,
} from '../common/utils/stats-buckets.js';
import { ImageStorageService } from '../images/image-storage.service.js';
import { isProblemAwaitingRecheck } from '../orders/problem-recheck.js';

import type { OperatingTypeResponseDto } from './dto/operating-type.dto.js';
import type { UpdateOrganizationDriveThruDto } from './dto/organization-drive-thru.dto.js';
import type { UpdateOrganizationMenuSettingsDto } from './dto/organization-menu-settings.dto.js';
import type { UpdateOrganizationOpeningDto } from './dto/organization-opening.dto.js';
import type { UpdateOrganizationReviewSettingsDto } from './dto/organization-review-settings.dto.js';
import type {
  OrganizationWifiResponseDto,
  UpdateOrganizationWifiDto,
} from './dto/organization-wifi.dto.js';
import type {
  OrganizationMemberResponseDto,
  OrganizationTeamMemberResponseDto,
} from './dto/organization-member-response.dto.js';
import type {
  MyOrganizationListItemDto,
  OrganizationDetailResponseDto,
} from './dto/organization-response.dto.js';
import type { OrganizationStatsResponseDto } from './dto/organization-stats.dto.js';
import {
  badRequestError,
  conflictError,
  forbiddenError,
  notFoundError,
} from './organization-errors.js';

type OrganizationWithPickupRules = Organization & typeof PICKUP_RULES;

const withPickupRules = <T extends Organization>(row: T) => ({
  ...row,
  comingSoon: isComingSoon(row, new Date()),
  ...PICKUP_RULES,
});

const upcomingSpecialHoursWindow = () => {
  const now = Date.now();

  return {
    from: new Date(now - DAY_MS),
    through: new Date(now + (PICKUP_ADVANCE_DAYS + 1) * DAY_MS),
  };
};

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly imageStorageService: ImageStorageService,
  ) {}

  async organizations(
    includeClosed?: boolean,
  ): Promise<OrganizationDetailResponseDto[]> {
    const organizations = await this.db.query.organization.findMany({
      where: includeClosed ? undefined : isNull(organization.closedAt),
      orderBy: [asc(organization.createdAt)],
    });
    if (organizations.length === 0) return [];

    const { from, through } = upcomingSpecialHoursWindow();
    const specialHours = await findSpecialHoursByOrganization(
      this.db,
      organizations.map(({ id }) => id),
      from,
      through,
    );

    return organizations.map((org) => ({
      ...withPickupRules(org),
      specialHours: specialHours.get(org.id) ?? [],
    }));
  }

  async organizationMembers(
    organizationId: string,
    { showcasedOnly = false } = {},
  ): Promise<OrganizationMemberResponseDto[]> {
    const members = await this.db.query.member.findMany({
      where: and(
        eq(member.organizationId, organizationId),
        showcasedOnly
          ? and(
              eq(member.showcase, true),
              eq(member.joinedAsPlatformAdmin, false),
            )
          : undefined,
      ),
      orderBy: [asc(member.createdAt)],
      with: {
        user: {
          with: {
            teamMembers: {
              with: { team: true },
            },
          },
        },
      },
    });

    const now = new Date();

    return members
      .filter(
        ({ user: { banned, banExpires } }) =>
          !showcasedOnly || !banned || (!!banExpires && banExpires <= now),
      )
      .map(({ id, role, showcase, createdAt, user }) => ({
        id,
        role,
        showcase,
        createdAt,
        userId: user.id,
        firstName: user.firstName,
        lastName: user.lastName || null,
        image: user.image || null,
        bio: user.bio || null,
        teams: user.teamMembers
          .filter(({ team }) => team.organizationId === organizationId)
          .map(({ team }) => ({ id: team.id, name: team.name })),
      }));
  }

  async organizationTeam(
    slug: string,
  ): Promise<OrganizationTeamMemberResponseDto[]> {
    const org = await this.organizationBySlug(slug);
    if (!org) throw organizationNotFoundError();
    if (org.closedAt) return [];

    const members = await this.organizationMembers(org.id, {
      showcasedOnly: true,
    });

    return members.map(
      ({ bio, firstName, id, image, lastName, role, teams }) => ({
        bio,
        firstName,
        id,
        image: this.imageStorageService.publicMemberImage(image),
        lastName,
        role,
        teams,
      }),
    );
  }

  async setMemberShowcase(
    organizationId: string,
    memberId: string,
    showcase: boolean,
    actor: { role: string; userId: string },
  ): Promise<{ id: string; showcase: boolean }> {
    await this.assertOrganizationWritable(organizationId);

    const target = await this.db.query.member.findFirst({
      where: and(
        eq(member.id, memberId),
        eq(member.organizationId, organizationId),
      ),
      columns: { joinedAsPlatformAdmin: true, userId: true },
    });
    if (!target) throw notFoundError('memberNotFound');

    const isSelf = target.userId === actor.userId;
    if (!isSelf && !isAuthorized(actor.role, { member: ['update'] }))
      throw accessForbiddenError();
    if (showcase && !isSelf) throw forbiddenError('showcaseOpenSelfOnly');
    if (showcase && target.joinedAsPlatformAdmin)
      throw forbiddenError('showcaseJoinedAsPlatformAdmin');

    const [updated] = await this.db
      .update(member)
      .set({ showcase })
      .where(
        and(eq(member.id, memberId), eq(member.organizationId, organizationId)),
      )
      .returning({ id: member.id, showcase: member.showcase });
    if (!updated) throw notFoundError('memberNotFound');

    return updated;
  }

  async confirmOwner(
    organizationId: string,
    memberId: string,
    actor: { platformAdmin: boolean; userId: string },
  ): Promise<Member> {
    await this.assertOrganizationWritable(organizationId);

    if (!actor.platformAdmin) {
      const own = await this.db.query.member.findFirst({
        where: and(
          eq(member.organizationId, organizationId),
          eq(member.userId, actor.userId),
        ),
        columns: { joinedAsPlatformAdmin: true, role: true },
      });
      if (own?.role !== 'owner' || own.joinedAsPlatformAdmin)
        throw accessForbiddenError();
    }

    const [confirmed] = await this.db
      .update(member)
      .set({ joinedAsPlatformAdmin: false })
      .where(
        and(
          eq(member.id, memberId),
          eq(member.organizationId, organizationId),
          eq(member.role, 'owner'),
          eq(member.joinedAsPlatformAdmin, true),
        ),
      )
      .returning();
    if (confirmed) return confirmed;

    const target = await this.db.query.member.findFirst({
      where: and(
        eq(member.id, memberId),
        eq(member.organizationId, organizationId),
      ),
      columns: { id: true },
    });
    if (!target) throw notFoundError('memberNotFound');

    throw conflictError('notJoinedAsPlatformAdmin');
  }

  private async assertOrganizationWritable(organizationId: string) {
    const store = await this.db.query.organization.findFirst({
      where: eq(organization.id, organizationId),
      columns: { closedAt: true },
    });
    if (store?.closedAt) throw organizationReadOnlyError();
  }

  async platformAdminMemberIds(organizationId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: member.id })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(eq(member.organizationId, organizationId), eq(user.role, 'admin')),
      );

    return rows.map(({ id }) => id);
  }

  private async assertNoOpenWork(
    tx: Tx,
    organizationId: string,
  ): Promise<void> {
    const [
      [{ orders }],
      [{ unreconciledOrders }],
      [{ tickets }],
      [{ reservations }],
    ] = await Promise.all([
      tx
        .select({ orders: count() })
        .from(order)
        .where(
          and(
            eq(order.sellerId, organizationId),
            inArray(order.orderStatus, [
              'OrderPaymentDue',
              'OrderProcessing',
              'OrderPickupAvailable',
            ]),
          ),
        ),
      tx
        .select({ unreconciledOrders: count() })
        .from(order)
        .where(
          and(
            eq(order.sellerId, organizationId),
            isProblemAwaitingRecheck(Date.now()),
            // 帶券的異常單查到已付款也不會自動轉回製作中，等不到結果，不擋停業
            isNull(order.discountCode),
          ),
        ),
      tx
        .select({ tickets: count() })
        .from(waitlistTicket)
        .where(
          and(
            eq(waitlistTicket.organizationId, organizationId),
            inArray(waitlistTicket.status, [...WAITLIST_ACTIVE_STATUSES]),
          ),
        ),
      tx
        .select({ reservations: count() })
        .from(reservation)
        .where(
          and(
            eq(reservation.organizationId, organizationId),
            eq(reservation.status, 'booked'),
            gt(reservation.endAt, new Date()),
          ),
        ),
    ]);
    if (orders || unreconciledOrders || tickets || reservations)
      throw organizationHasOpenWorkError(
        orders,
        unreconciledOrders,
        tickets,
        reservations,
      );
  }

  async setClosed(
    organizationId: string,
    closed: boolean,
  ): Promise<OrganizationWithPickupRules> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(organization)
        .where(eq(organization.id, organizationId))
        .for('no key update');
      if (!current) throw organizationNotFoundError();
      if (closed && current.closedAt) return withPickupRules(current);

      if (closed) await this.assertNoOpenWork(tx, organizationId);

      const [updated] = await tx
        .update(organization)
        .set({ closedAt: closed ? new Date() : null })
        .where(eq(organization.id, organizationId))
        .returning();

      return withPickupRules(updated);
    });
  }

  async setOpening(
    organizationId: string,
    { comingSoon, openingDate }: UpdateOrganizationOpeningDto,
  ): Promise<OrganizationWithPickupRules> {
    if (!comingSoon && openingDate)
      throw badRequestError('openingDateRequiresComingSoon');

    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, organizationId);

      if (comingSoon) {
        const now = new Date();
        const [{ orders }] = await tx
          .select({ orders: count() })
          .from(order)
          .where(
            and(
              eq(order.sellerId, organizationId),
              eq(order.mode, 'pickup'),
              // 開幕前員工試單本來就會成立
              eq(order.isTrial, false),
              inArray(order.orderStatus, [
                'OrderPaymentDue',
                'OrderProcessing',
                'OrderPickupAvailable',
              ]),
              gte(order.pickupTime, new Date(platformMidnight(now.getTime()))),
              openingDate
                ? lt(
                    order.pickupTime,
                    new Date(`${openingDate}T00:00:00${STORE_UTC_OFFSET}`),
                  )
                : undefined,
            ),
          );
        if (orders)
          throw conflictError('openingHasPickupOrders', { count: orders });

        const [{ reservations }] = await tx
          .select({ reservations: count() })
          .from(reservation)
          .where(
            and(
              eq(reservation.organizationId, organizationId),
              eq(reservation.status, 'booked'),
              gt(reservation.endAt, now),
              openingDate
                ? lt(reservation.serviceDate, openingDate)
                : undefined,
            ),
          );
        if (reservations)
          throw conflictError('openingHasReservations', {
            count: reservations,
          });
      }

      const [updated] = await tx
        .update(organization)
        .set({ comingSoon, openingDate })
        .where(eq(organization.id, organizationId))
        .returning();

      return withPickupRules(updated);
    });
  }

  async setDriveThru(
    organizationId: string,
    { driveThruEnabled }: UpdateOrganizationDriveThruDto,
  ): Promise<OrganizationWithPickupRules> {
    const [updated] = await this.db
      .update(organization)
      .set({ driveThruEnabled })
      .where(eq(organization.id, organizationId))
      .returning();
    if (!updated) throw organizationNotFoundError();

    return withPickupRules(updated);
  }

  async setMenuSettings(
    organizationId: string,
    settings: UpdateOrganizationMenuSettingsDto,
  ): Promise<OrganizationWithPickupRules> {
    const [updated] = Object.values(settings).some(
      (value) => value !== undefined,
    )
      ? await this.db
          .update(organization)
          .set(settings)
          .where(eq(organization.id, organizationId))
          .returning()
      : await this.db
          .select()
          .from(organization)
          .where(eq(organization.id, organizationId));
    if (!updated) throw organizationNotFoundError();

    return withPickupRules(updated);
  }

  async setReviewSettings(
    organizationId: string,
    { googleReviewUrl }: UpdateOrganizationReviewSettingsDto,
  ): Promise<OrganizationWithPickupRules> {
    const [updated] = await this.db
      .update(organization)
      .set({ googleReviewUrl })
      .where(eq(organization.id, organizationId))
      .returning();
    if (!updated) throw organizationNotFoundError();

    return withPickupRules(updated);
  }

  async operatingType(
    organizationId: string,
  ): Promise<OperatingTypeResponseDto> {
    const [found] = await this.db
      .select({ operatingType: organizationOperatingType.operatingType })
      .from(organization)
      .leftJoin(
        organizationOperatingType,
        eq(organizationOperatingType.organizationId, organization.id),
      )
      .where(eq(organization.id, organizationId));
    if (!found) throw organizationNotFoundError();

    return { operatingType: found.operatingType ?? 'unclassified' };
  }

  async setOperatingType(
    organizationId: string,
    operatingType: OrganizationOperatingType,
  ): Promise<OperatingTypeResponseDto> {
    const found = await this.db.query.organization.findFirst({
      where: eq(organization.id, organizationId),
      columns: { id: true },
    });
    if (!found) throw organizationNotFoundError();

    await this.db
      .insert(organizationOperatingType)
      .values({ organizationId, operatingType })
      .onConflictDoUpdate({
        target: organizationOperatingType.organizationId,
        set: { operatingType },
      });

    return { operatingType };
  }

  async wifi(organizationId: string): Promise<OrganizationWifiResponseDto> {
    const found = await this.db.query.organizationWifi.findFirst({
      where: eq(organizationWifi.organizationId, organizationId),
      columns: { ssid: true, password: true },
    });

    return found ?? { ssid: '', password: '' };
  }

  async setWifi(
    organizationId: string,
    { ssid, password }: UpdateOrganizationWifiDto,
  ): Promise<OrganizationWifiResponseDto> {
    await this.db
      .insert(organizationWifi)
      .values({ organizationId, ssid, password })
      .onConflictDoUpdate({
        target: organizationWifi.organizationId,
        set: { ssid, password },
      });

    return { ssid, password };
  }

  async myOrganizations(userId: string): Promise<MyOrganizationListItemDto[]> {
    const rows = await this.db
      .select({
        organization,
        role: member.role,
        joinedAsPlatformAdmin: member.joinedAsPlatformAdmin,
      })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, userId))
      .orderBy(desc(organization.createdAt));

    const deletableIds = await getDeletableOrganizationIds(
      rows
        .filter(({ role }) => isAuthorized(role, { organization: ['delete'] }))
        .map(({ organization: { id } }) => id),
    );

    return rows.map(({ organization: row, role, joinedAsPlatformAdmin }) => ({
      ...withPickupRules(row),
      canUpdate: isAuthorized(role, { organization: ['update'] }),
      deletable: deletableIds.has(row.id),
      joinedAsPlatformAdmin,
    }));
  }

  async organizationBySlug(
    slug: string,
  ): Promise<OrganizationWithPickupRules | null> {
    const current = await this.db.query.organization.findFirst({
      where: eq(organization.slug, slug),
    });
    if (current) return withPickupRules(current);

    const previous = await this.db.query.organizationSlugHistory.findFirst({
      where: eq(organizationSlugHistory.slug, slug),
      columns: { organizationId: true },
    });

    if (!previous) return null;

    const renamed = await this.db.query.organization.findFirst({
      where: eq(organization.id, previous.organizationId),
    });

    return renamed ? withPickupRules(renamed) : null;
  }

  upcomingSpecialHours(organizationId: string) {
    const { from, through } = upcomingSpecialHoursWindow();

    return findSpecialHours(this.db, organizationId, from, through);
  }

  async getStats(
    memberUserId: string | null,
    query: StatsBucketQueryDto,
  ): Promise<OrganizationStatsResponseDto> {
    const {
      bucketIndexOf,
      bucketStarts,
      previousSince,
      previousUntil,
      since,
      until,
    } = getStatsWindow(query);
    const visible = memberUserId
      ? inArray(
          organization.id,
          this.db
            .select({ id: member.organizationId })
            .from(member)
            .where(eq(member.userId, memberUserId)),
        )
      : undefined;
    const createdIn = (from: Date, to: Date) =>
      and(
        visible,
        gte(organization.createdAt, utcTimestampParam(from)),
        lt(organization.createdAt, utcTimestampParam(to)),
      );

    const [[{ total }], bucketRows, [{ previous }]] = await Promise.all([
      this.db.select({ total: count() }).from(organization).where(visible),
      this.db
        .select({
          index: bucketIndexOf(organization.createdAt),
          organizations: count(),
        })
        .from(organization)
        .where(createdIn(since, until))
        .groupBy(sql`1`),
      this.db
        .select({ previous: count() })
        .from(organization)
        .where(createdIn(previousSince, previousUntil)),
    ]);

    const organizationsByIndex = new Map(
      bucketRows.map(({ index, organizations }) => [index, organizations]),
    );

    return {
      total,
      buckets: bucketStarts.map((start, index) => ({
        start,
        organizations: organizationsByIndex.get(index) ?? 0,
      })),
      previous,
    };
  }
}
