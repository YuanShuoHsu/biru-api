import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';

import type { Transaction } from '../attendance/attendance-audit.js';
import {
  catalogItem,
  catalogMedia,
  catalogModifier,
  type CatalogMedia,
} from '../db/schema/catalog.js';

import { badRequestError } from './catalog-errors.js';
import {
  catalogMediaKey,
  MAX_CATALOG_MEDIA,
  type CatalogMediaDto,
  type CatalogMediaResponseDto,
} from './dto/catalog-media.dto.js';

type MediaOwner = { catalogItemId: string } | { catalogModifierId: string };

const ownedBy = (owner: MediaOwner) =>
  'catalogItemId' in owner
    ? eq(catalogMedia.catalogItemId, owner.catalogItemId)
    : eq(catalogMedia.catalogModifierId, owner.catalogModifierId);

export const mediaQuery = {
  columns: { id: true, image: true, type: true, url: true },
  orderBy: [asc(catalogMedia.sortOrder), asc(catalogMedia.id)] as SQL[],
} as const;

export const toMedia = ({
  id,
  image,
  type,
  url,
}: Pick<
  CatalogMedia,
  'id' | 'image' | 'type' | 'url'
>): CatalogMediaResponseDto => ({ id, type, imageUrl: image, url });

export const selectMedia = async (
  tx: Transaction,
  owner: MediaOwner,
): Promise<CatalogMediaResponseDto[]> =>
  (
    await tx
      .select()
      .from(catalogMedia)
      .where(ownedBy(owner))
      .orderBy(...mediaQuery.orderBy)
  ).map(toMedia);

export const replaceMedia = async (
  tx: Transaction,
  owner: MediaOwner,
  cover: string | null,
  media: CatalogMediaDto[] | undefined,
) => {
  const scope = ownedBy(owner);
  if (media) {
    const currentIds = new Map(
      (await tx.select().from(catalogMedia).where(scope)).map((row) => [
        catalogMediaKey(row),
        row.id,
      ]),
    );
    const rows = media.map(({ image, type, url }, sortOrder) => ({
      id: currentIds.get(catalogMediaKey({ image, url })) ?? uuidv4(),
      ...owner,
      image,
      type,
      url,
      sortOrder,
    }));
    await tx.delete(catalogMedia).where(
      and(
        scope,
        notInArray(
          catalogMedia.id,
          rows.map(({ id }) => id),
        ),
      ),
    );
    if (rows.length)
      await tx
        .insert(catalogMedia)
        .values(rows)
        .onConflictDoUpdate({
          target: catalogMedia.id,
          set: {
            image: sql`excluded.image`,
            sortOrder: sql`excluded.sort_order`,
            updatedAt: new Date(),
          },
          setWhere: or(
            ne(catalogMedia.image, sql`excluded.image`),
            ne(catalogMedia.sortOrder, sql`excluded.sort_order`),
          ),
        });
  }
  if (!cover && (await tx.$count(catalogMedia, scope)))
    throw badRequestError('catalogMediaCoverRequired');
};

export const isRestoredMediaValid = async (
  tx: Transaction,
  {
    catalogItemIds,
    catalogModifierIds,
  }: { catalogItemIds: string[]; catalogModifierIds: string[] },
): Promise<boolean> => {
  for (const { table, ids, ownerColumn } of [
    {
      table: catalogItem,
      ids: catalogItemIds,
      ownerColumn: catalogMedia.catalogItemId,
    },
    {
      table: catalogModifier,
      ids: catalogModifierIds,
      ownerColumn: catalogMedia.catalogModifierId,
    },
  ]) {
    if (!ids.length) continue;

    const locked = tx
      .$with('locked')
      .as(
        tx
          .select({ id: table.id, image: table.image })
          .from(table)
          .where(inArray(table.id, ids))
          .orderBy(asc(table.id))
          .for('no key update'),
      );
    const [invalid] = await tx
      .with(locked)
      .select({ id: locked.id })
      .from(locked)
      .where(
        or(
          isNull(locked.image),
          sql`(SELECT count(*) FROM ${catalogMedia} WHERE ${eq(ownerColumn, locked.id)}) > ${MAX_CATALOG_MEDIA}`,
        ),
      )
      .limit(1);
    if (invalid) return false;
  }

  return true;
};
