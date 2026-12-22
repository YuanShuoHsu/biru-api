import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../../test/pglite.js';
import * as schema from '../../db/schema/index.js';
import { recipe } from '../../db/schema/inventory.js';
import { menu, menuItem, menuSection } from '../../db/schema/menus.js';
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
    await pglite.insert(menuSection).values({
      id: 'drinks',
      menuId: 'menu',
      name: { 'zh-TW': '飲品' },
      sortOrder: 0,
    });
    await pglite.insert(menuItem).values({
      id: 'latte',
      menuId: 'menu',
      menuSectionId: 'drinks',
      name: { 'zh-TW': '拿鐵' },
      sortOrder: 0,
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
  it.each([
    [
      'menuSection',
      { catalogSectionId: 'coffee', name: { 'zh-TW': '咖啡' } },
      ['coffee'],
    ],
    [
      'modifier',
      { catalogModifierId: 'oat', displayName: { 'zh-TW': '燕麥奶' } },
      ['oat'],
    ],
    ['menuItem', { menuSectionId: null, name: { 'zh-TW': '拿鐵' } }, []],
  ] as const)(
    'nests a %s under the catalog row it is keyed by',
    async (resource, row, ancestorIds) => {
      const labels = await resolveAuditLabels(
        {} as DrizzleDB,
        resource,
        new Map([['row', { id: 'row', ...row }]]),
      );

      expect(labels.get('row')?.ancestorIds).toEqual(ancestorIds);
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
