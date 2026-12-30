import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { asc, desc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import {
  findOrganizationCurrencies,
  organizationNotFoundError,
} from '../common/utils/organizations.js';
import { catalogItem, catalogSection } from '../db/schema/catalog.js';
import { organization } from '../db/schema/organizations.js';
import { promotion, type Promotion } from '../db/schema/promotions.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  MENU_UPDATED_EVENT,
  type MenuUpdatedEvent,
} from '../events/menu-updated.event.js';

import type {
  CreatePromotionDto,
  UpdatePromotionDto,
} from './dto/create-promotion.dto.js';
import type {
  PromotionListResponseDto,
  PromotionResponseDto,
} from './dto/promotion-response.dto.js';
import { promotionOrganizationIds } from './item-promotion.js';
import { badRequestError, notFoundError } from './promotion-errors.js';

type PromotionTerms = Pick<
  Promotion,
  | 'applicableOrganizationIds'
  | 'catalogItemIds'
  | 'catalogSectionIds'
  | 'validFrom'
  | 'validThrough'
> & { discountType: Promotion['discountType']; discountValue: number };

const unique = (ids: string[]) => [...new Set(ids)];

const dateOf = (value: string | null | undefined) =>
  value ? new Date(value) : null;

@Injectable()
export class PromotionsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // 開著的點餐頁要重抓菜單才看得到新的促銷價
  private async refreshMenus(
    ...applicable: Promotion['applicableOrganizationIds'][]
  ): Promise<void> {
    for (const organizationId of await promotionOrganizationIds(
      this.db,
      applicable,
    ))
      this.eventEmitter.emit(MENU_UPDATED_EVENT, {
        organizationId,
      } satisfies MenuUpdatedEvent);
  }

  private async find(where?: SQL): Promise<PromotionResponseDto[]> {
    const rows = await this.db
      .select()
      .from(promotion)
      .where(where)
      .orderBy(desc(promotion.createdAt), asc(promotion.id));
    const [items, sections] = await Promise.all([
      this.db
        .select({ id: catalogItem.id, name: catalogItem.name })
        .from(catalogItem)
        .where(
          inArray(
            catalogItem.id,
            unique(rows.flatMap(({ catalogItemIds }) => catalogItemIds)),
          ),
        ),
      this.db
        .select({ id: catalogSection.id, name: catalogSection.name })
        .from(catalogSection)
        .where(
          inArray(
            catalogSection.id,
            unique(rows.flatMap(({ catalogSectionIds }) => catalogSectionIds)),
          ),
        ),
    ]);
    const itemNames = new Map(items.map(({ id, name }) => [id, name]));
    const sectionNames = new Map(sections.map(({ id, name }) => [id, name]));

    return rows.map(({ catalogItemIds, catalogSectionIds, ...row }) => ({
      ...row,
      catalogItems: catalogItemIds.map((id) => ({
        id,
        name: itemNames.get(id) ?? null,
      })),
      catalogSections: catalogSectionIds.map((id) => ({
        id,
        name: sectionNames.get(id) ?? null,
      })),
    }));
  }

  async findAll(): Promise<PromotionListResponseDto> {
    const data = await this.find();

    return { data, total: data.length };
  }

  async findAllForOrganization(
    slug: string,
  ): Promise<PromotionListResponseDto> {
    const found = await this.db.query.organization.findFirst({
      columns: { id: true },
      where: eq(organization.slug, slug),
    });
    if (!found) throw organizationNotFoundError();

    const data = await this.find(
      or(
        isNull(promotion.applicableOrganizationIds),
        sql`${found.id} = ANY(${promotion.applicableOrganizationIds})`,
      ),
    );

    return { data, total: data.length };
  }

  async findOne(id: string): Promise<PromotionResponseDto> {
    const [found] = await this.find(eq(promotion.id, id));
    if (!found) throw notFoundError('notFound');

    return found;
  }

  private async assertTerms(
    db: Pick<DrizzleDB, 'select' | 'selectDistinct'>,
    terms: PromotionTerms,
    saved?: Promotion,
  ): Promise<string | undefined> {
    if (terms.discountType === 'percentage' && terms.discountValue > 100)
      throw badRequestError('percentageTooHigh');
    if (
      terms.discountType === 'fixed' &&
      !Number.isInteger(terms.discountValue)
    )
      throw badRequestError('fixedValueNotInteger');
    if (
      terms.validFrom &&
      terms.validThrough &&
      terms.validFrom >= terms.validThrough
    )
      throw badRequestError('scheduleInvalid');

    const {
      applicableOrganizationIds,
      catalogItemIds: itemIds,
      catalogSectionIds: sectionIds,
    } = terms;
    if (!itemIds.length && !sectionIds.length)
      throw badRequestError('targetsRequired');

    const [organizations, items, sections] = await Promise.all([
      db
        .select({ id: organization.id, closedAt: organization.closedAt })
        .from(organization)
        .where(inArray(organization.id, applicableOrganizationIds ?? [])),
      db
        .select({
          id: catalogItem.id,
          ownerId: catalogItem.ownerOrganizationId,
        })
        .from(catalogItem)
        .where(inArray(catalogItem.id, itemIds)),
      db
        .select({
          id: catalogSection.id,
          ownerId: catalogSection.ownerOrganizationId,
        })
        .from(catalogSection)
        .where(inArray(catalogSection.id, sectionIds)),
    ]);

    // 選定後才刪除或停業的仍留在促銷上，編輯其他欄位時不擋
    const hasUnknown = (
      ids: string[],
      rows: { id: string }[],
      savedIds: string[] = [],
    ) =>
      ids.some(
        (id) => !savedIds.includes(id) && !rows.some((row) => row.id === id),
      );
    const savedOrganizationIds = saved?.applicableOrganizationIds ?? [];
    if (
      hasUnknown(
        applicableOrganizationIds ?? [],
        organizations,
        savedOrganizationIds,
      )
    )
      throw badRequestError('applicableOrganizationNotFound');
    if (
      organizations.some(
        ({ closedAt, id }) => closedAt && !savedOrganizationIds.includes(id),
      )
    )
      throw badRequestError('organizationClosed');
    if (
      hasUnknown(itemIds, items, saved?.catalogItemIds) ||
      hasUnknown(sectionIds, sections, saved?.catalogSectionIds)
    )
      throw badRequestError('targetNotFound');

    const onlyOrganizationId =
      applicableOrganizationIds?.length === 1
        ? applicableOrganizationIds[0]
        : null;
    if (
      [...items, ...sections].some(
        ({ ownerId }) => ownerId !== null && ownerId !== onlyOrganizationId,
      )
    )
      throw badRequestError('exclusiveTarget');

    return this.resolveDiscountCurrency(db, terms, saved);
  }

  private async resolveDiscountCurrency(
    db: Pick<DrizzleDB, 'selectDistinct'>,
    { applicableOrganizationIds, discountType }: PromotionTerms,
    saved?: Promotion,
  ): Promise<string | undefined> {
    // 開了其他幣別的門市後，原本的定額促銷仍能編輯，只是不套用到那些門市
    if (
      saved?.discountType === discountType &&
      isDeepStrictEqual(
        saved.applicableOrganizationIds,
        applicableOrganizationIds,
      )
    )
      return undefined;

    const currencies = await findOrganizationCurrencies(
      db,
      applicableOrganizationIds,
    );
    if (discountType === 'fixed' && currencies.length > 1)
      throw badRequestError('currencyMixed');

    return currencies.length === 1 ? currencies[0] : undefined;
  }

  async create(dto: CreatePromotionDto): Promise<PromotionResponseDto> {
    const terms = {
      applicableOrganizationIds: dto.applicableOrganizationIds?.length
        ? unique(dto.applicableOrganizationIds)
        : null,
      catalogItemIds: unique(dto.catalogItemIds ?? []),
      catalogSectionIds: unique(dto.catalogSectionIds ?? []),
      discountType: dto.discountType,
      discountValue: dto.discountValue,
      validFrom: dateOf(dto.validFrom),
      validThrough: dateOf(dto.validThrough),
    };
    const discountCurrency = await this.assertTerms(this.db, terms);

    const id = randomUUID();
    await this.db.insert(promotion).values({
      ...terms,
      id,
      name: dto.name,
      discountCurrency,
      discountValue: dto.discountValue.toFixed(2),
      isMemberOnly: dto.isMemberOnly,
      availableHours: dto.availableHours || null,
      isActive: dto.isActive,
    });
    await this.refreshMenus(terms.applicableOrganizationIds);

    return this.findOne(id);
  }

  async update(
    id: string,
    dto: UpdatePromotionDto,
  ): Promise<PromotionResponseDto> {
    const applicable = await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select()
        .from(promotion)
        .where(eq(promotion.id, id))
        .for('update');
      if (!found) throw notFoundError('notFound');

      const terms = {
        applicableOrganizationIds:
          dto.applicableOrganizationIds === undefined
            ? found.applicableOrganizationIds
            : dto.applicableOrganizationIds?.length
              ? unique(dto.applicableOrganizationIds)
              : null,
        catalogItemIds: unique(dto.catalogItemIds ?? found.catalogItemIds),
        catalogSectionIds: unique(
          dto.catalogSectionIds ?? found.catalogSectionIds,
        ),
        discountType: dto.discountType ?? found.discountType,
        discountValue: dto.discountValue ?? Number(found.discountValue),
        validFrom:
          dto.validFrom === undefined ? found.validFrom : dateOf(dto.validFrom),
        validThrough:
          dto.validThrough === undefined
            ? found.validThrough
            : dateOf(dto.validThrough),
      };
      const discountCurrency = await this.assertTerms(tx, terms, found);

      await tx
        .update(promotion)
        .set({
          ...terms,
          name: dto.name,
          discountCurrency,
          discountValue: terms.discountValue.toFixed(2),
          isMemberOnly: dto.isMemberOnly,
          ...(dto.availableHours !== undefined && {
            availableHours: dto.availableHours || null,
          }),
          isActive: dto.isActive,
          updatedAt: new Date(),
        })
        .where(eq(promotion.id, id));

      return [found.applicableOrganizationIds, terms.applicableOrganizationIds];
    });
    await this.refreshMenus(...applicable);

    return this.findOne(id);
  }

  async remove(id: string): Promise<void> {
    const [deleted] = await this.db
      .delete(promotion)
      .where(eq(promotion.id, id))
      .returning({
        applicableOrganizationIds: promotion.applicableOrganizationIds,
      });
    if (!deleted) throw notFoundError('notFound');
    await this.refreshMenus(deleted.applicableOrganizationIds);
  }
}
