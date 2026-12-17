import { ConfigService } from '@nestjs/config';

import { and, eq, getTableName, sql } from 'drizzle-orm';

import { IMAGE_DATA_URL_MAX_LENGTH } from '../src/common/constants/image.js';
import { db } from '../src/db/index.js';
import { deletedRecord, organization, user } from '../src/db/schema/index.js';
import { SWEPT_IMAGE_COLUMNS } from '../src/images/image-orphans.service.js';
import { ImageStorageService } from '../src/images/image-storage.service.js';
import { IMAGE_TABLES } from '../src/images/images.service.js';
import {
  isStorableImageDataUrl,
  parseImageDataUrl,
  type ImageKind,
} from '../src/images/image-url.js';

const apply = process.argv.includes('--apply');

const REJECTED_NOTE = `not a png, jpeg or webp data URL of at most ${IMAGE_DATA_URL_MAX_LENGTH} characters, left in place`;

const imageSources = [
  ...(
    Object.entries(IMAGE_TABLES) as [
      ImageKind,
      (typeof IMAGE_TABLES)[ImageKind],
    ][]
  ).map(([kind, table]) => ({
    kind,
    table,
    id: table.id,
    image: table.image,
    replace: (id: string, from: string, image: string) =>
      db
        .update(table)
        .set({ image, updatedAt: sql`${table.updatedAt}` })
        .where(and(eq(table.id, id), eq(table.image, from)))
        .returning({ id: table.id }),
  })),
  {
    kind: 'user' as const,
    table: user,
    id: user.id,
    image: user.image,
    accepts: isStorableImageDataUrl,
    replace: (id: string, from: string, image: string) =>
      db
        .update(user)
        .set({ image, updatedAt: sql`${user.updatedAt}` })
        .where(and(eq(user.id, id), eq(user.image, from)))
        .returning({ id: user.id }),
  },
  {
    kind: 'organization' as const,
    table: organization,
    id: organization.id,
    image: organization.logo,
    accepts: isStorableImageDataUrl,
    replace: (id: string, from: string, logo: string) =>
      db
        .update(organization)
        .set({ logo })
        .where(and(eq(organization.id, id), eq(organization.logo, from)))
        .returning({ id: organization.id }),
  },
];

async function main() {
  const imageStorage = new ImageStorageService(new ConfigService());

  for (const source of imageSources) {
    const { kind, table, id: idColumn, image, replace } = source;
    const accepts = 'accepts' in source ? source.accepts : undefined;
    const isDataUrl = sql`starts_with(${image}, 'data:')`;
    const rows = await db
      .select({
        id: idColumn,
        bytes: sql<number>`octet_length(${image})`.mapWith(Number),
      })
      .from(table)
      .where(isDataUrl);
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
    console.log(`${kind}: ${rows.length} data URL images, ${bytes} bytes`);
    if (!apply && !accepts) continue;

    let moved = 0;
    let skipped = 0;
    let rejected = 0;
    for (const { id } of rows) {
      const [row] = await db
        .select({ image })
        .from(table)
        .where(and(eq(idColumn, id), isDataUrl));
      if (!row?.image) {
        skipped++;
        continue;
      }
      if (accepts && !accepts(row.image)) {
        rejected++;
        continue;
      }
      if (!parseImageDataUrl(row.image)) {
        skipped++;
        continue;
      }
      if (!apply) continue;

      const stored = await imageStorage.store(kind, row.image);
      if (!stored.startsWith('https://')) {
        throw new Error(
          '--apply needs all S3_* variables and an https S3_PUBLIC_URL',
        );
      }
      const updated = await replace(id, row.image, stored);
      if (updated.length > 0) moved++;
      else skipped++;
    }
    const rejectedNote = accepts ? `${rejected} ${REJECTED_NOTE}` : '';
    if (!apply) console.log(`${kind}: ${rejectedNote}`);
    else
      console.log(
        [`${kind}: moved ${moved}`, `skipped ${skipped}`, rejectedNote]
          .filter(Boolean)
          .join(', '),
      );
  }

  for (const { kind, column } of SWEPT_IMAGE_COLUMNS) {
    const tableName = getTableName(column.table);
    const image = sql<string>`${deletedRecord.data} ->> ${column.name}`;
    const isDataUrl = and(
      eq(deletedRecord.tableName, tableName),
      sql`starts_with(${image}, 'data:')`,
    );
    const rows = await db
      .select({
        id: deletedRecord.id,
        bytes: sql<number>`octet_length(${image})`.mapWith(Number),
      })
      .from(deletedRecord)
      .where(isDataUrl);
    const bytes = rows.reduce((sum, row) => sum + row.bytes, 0);
    console.log(
      `deleted_record ${tableName}: ${rows.length} data URL images, ${bytes} bytes`,
    );

    let moved = 0;
    let skipped = 0;
    let rejected = 0;
    for (const { id } of rows) {
      const [row] = await db
        .select({ image })
        .from(deletedRecord)
        .where(and(eq(deletedRecord.id, id), isDataUrl));
      if (!row?.image) {
        skipped++;
        continue;
      }
      if (!isStorableImageDataUrl(row.image)) {
        rejected++;
        continue;
      }
      if (!apply) continue;

      const stored = await imageStorage.store(kind, row.image);
      if (!stored.startsWith('https://')) {
        throw new Error(
          '--apply needs all S3_* variables and an https S3_PUBLIC_URL',
        );
      }
      const updated = await db
        .update(deletedRecord)
        .set({
          data: sql`jsonb_set(${deletedRecord.data}, ${`{${column.name}}`}, to_jsonb(${stored}::text))`,
        })
        .where(and(eq(deletedRecord.id, id), eq(image, row.image)))
        .returning({ id: deletedRecord.id });
      if (updated.length > 0) moved++;
      else skipped++;
    }
    console.log(
      `deleted_record ${tableName}: ${apply ? `moved ${moved}, ` : ''}skipped ${skipped}, ${rejected} ${REJECTED_NOTE}`,
    );
  }

  console.log(apply ? 'Done.' : 'Dry run; pass --apply to move them.');
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
