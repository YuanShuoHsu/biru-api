import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import { seedStoreMenu } from '../../../test/store-menu.js';
import * as schema from '../../db/schema/index.js';
import { recipe } from '../../db/schema/inventory.js';
import { menu } from '../../db/schema/menus.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';

import { diffAuditRows } from './audit-diff.js';
import {
  AUDIT_IDENTITY_COLUMNS,
  AUDIT_IGNORED_COLUMNS,
  resolveAuditLabels,
} from './audit-resources.js';

const ORG = 'org';

describe('resolveAuditLabels recipe', () => {
  let client: PGlite;
  let db: DrizzleDB;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await pglite
      .insert(menu)
      .values({ id: 'menu', organizationId: ORG, name: { 'zh-TW': '菜單' } });
    await seedStoreMenu(db, {
      items: [{ id: 'latte', menuId: 'menu', name: { 'zh-TW': '拿鐵' } }],
    });
    await pglite.insert(recipe).values([
      {
        id: 'house-latte',
        menuItemId: 'latte',
        name: { 'zh-TW': '招牌拿鐵' },
        organizationId: ORG,
      },
      { id: 'draft', name: { 'zh-TW': '草稿' }, organizationId: ORG },
    ]);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it('nests a recipe under its menu item', async () => {
    const labels = await resolveAuditLabels(
      db,
      'recipe',
      new Map([
        ['house-latte', undefined],
        ['draft', undefined],
      ]),
    );

    expect(labels.get('house-latte')).toEqual({
      resourceLabel: { 'zh-TW': '招牌拿鐵' },
      ancestorIds: ['latte'],
    });
    expect(labels.get('draft')).toEqual({
      resourceLabel: { 'zh-TW': '草稿' },
      ancestorIds: [],
    });
  });

  it('uses the recipe row captured before a delete', async () => {
    const labels = await resolveAuditLabels(
      db,
      'recipe',
      new Map([
        [
          'gone',
          { id: 'gone', menuItemId: 'latte', name: { 'zh-TW': '已刪除' } },
        ],
      ]),
    );

    expect(labels.get('gone')).toEqual({
      resourceLabel: { 'zh-TW': '已刪除' },
      ancestorIds: ['latte'],
    });
  });
});

describe('resolveAuditLabels store catalog rows', () => {
  let client: PGlite;
  let db: DrizzleDB;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
    await client.exec(`
      insert into catalog_section (id, name) values ('coffee', '{"zh-TW":"咖啡"}');
      insert into catalog_item (id, name) values ('latte', '{"zh-TW":"拿鐵"}');
      insert into catalog_modifier_group (id, display_name) values ('milk', '{"zh-TW":"奶類"}');
      insert into catalog_modifier (id, catalog_modifier_group_id, display_name) values ('oat', 'milk', '{"zh-TW":"燕麥奶"}');
    `);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  it.each([
    ['menuSection', { catalogSectionId: 'coffee' }, '咖啡', ['coffee']],
    ['modifier', { catalogModifierId: 'oat' }, '燕麥奶', ['oat']],
    ['menuItem', { catalogItemId: 'latte' }, '拿鐵', []],
  ] as const)(
    'labels a %s with the catalog row it is linked to',
    async (resource, row, label, ancestorIds) => {
      const labels = await resolveAuditLabels(
        db,
        resource,
        new Map([['row', { id: 'row', ...row }]]),
      );

      expect(labels.get('row')).toEqual({
        resourceLabel: { 'zh-TW': label },
        ancestorIds,
      });
    },
  );
});

describe('resolveAuditLabels banner', () => {
  it('labels a banner by its alt text and leaves one without alt unlabeled', async () => {
    const labels = await resolveAuditLabels(
      {} as DrizzleDB,
      'banner',
      new Map([
        ['spring', { id: 'spring', alt: { 'zh-TW': '春季新品' } }],
        ['plain', { id: 'plain', alt: null }],
      ]),
    );

    expect(labels.get('spring')).toEqual({
      resourceLabel: { 'zh-TW': '春季新品' },
      ancestorIds: [],
    });
    expect(labels.get('plain')).toEqual({
      resourceLabel: null,
      ancestorIds: [],
    });
  });
});

describe('AUDIT_IGNORED_COLUMNS order', () => {
  it('leaves the held offer stock reservation out of an order diff', () => {
    expect(
      diffAuditRows(
        { orderStatus: 'OrderPaymentDue', heldOfferStock: { offer: 2 } },
        { orderStatus: 'OrderCancelled', heldOfferStock: null },
        AUDIT_IGNORED_COLUMNS.order,
      ),
    ).toEqual({
      orderStatus: { before: 'OrderPaymentDue', after: 'OrderCancelled' },
    });
  });
});

describe('AUDIT_IGNORED_COLUMNS waitlistTicket', () => {
  it('leaves the fingerprint of the registration out of a waitlist ticket diff', () => {
    expect(
      diffAuditRows(
        undefined,
        { idempotencyFingerprint: 'hash', partySize: 2 },
        AUDIT_IGNORED_COLUMNS.waitlistTicket,
      ),
    ).toEqual({ partySize: { before: null, after: 2 } });
  });
});

describe('AUDIT_IGNORED_COLUMNS reservationTable', () => {
  it('keeps only the table number of a moved reservation', () => {
    expect(
      diffAuditRows(
        undefined,
        { reservationId: 'r1', status: 'booked', tableNumber: 5 },
        AUDIT_IGNORED_COLUMNS.reservationTable,
      ),
    ).toEqual({ tableNumber: { before: null, after: 5 } });
  });
});

describe('AUDIT_IDENTITY_COLUMNS', () => {
  const diff = (
    before: Parameters<typeof diffAuditRows>[0],
    after: Parameters<typeof diffAuditRows>[1],
  ) =>
    diffAuditRows(before, after, [], AUDIT_IDENTITY_COLUMNS.catalogItemAddOn);
  const addOn = {
    addOnCatalogItemId: 'cookie',
    addOnCatalogSectionId: null,
    price: '20.00',
  };

  it('names the child row when only its other columns changed', () => {
    expect(diff(addOn, { ...addOn, price: '30.00' })).toEqual({
      addOnCatalogItemId: { after: 'cookie' },
      price: { before: '20.00', after: '30.00' },
    });
  });

  it('records nothing when the child row did not change', () => {
    expect(diff(addOn, { ...addOn })).toEqual({});
  });

  it('keeps both sides when the identity itself changed', () => {
    expect(diff(addOn, { ...addOn, addOnCatalogItemId: 'scone' })).toEqual({
      addOnCatalogItemId: { before: 'cookie', after: 'scone' },
    });
  });

  it('keeps both sides of a created row', () => {
    expect(diff(undefined, addOn)).toEqual({
      addOnCatalogItemId: { before: null, after: 'cookie' },
      price: { before: null, after: '20.00' },
    });
  });
});
