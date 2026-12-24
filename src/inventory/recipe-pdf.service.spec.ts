import { readFileSync } from 'node:fs';

import type { HttpException } from '@nestjs/common';
import type { I18nService } from 'nestjs-i18n';
import PDFDocument from 'pdfkit';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import { type PdfRecipe, RecipePdfService } from './recipe-pdf.service.js';

const i18n = {
  t: (key: string, { lang, args }: { lang: string; args?: object }) => {
    const [namespace, ...path] = key.split('.');
    const text = path.reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      JSON.parse(
        readFileSync(
          new URL(`../i18n/${lang}/${namespace}.json`, import.meta.url),
          'utf8',
        ),
      ),
    ) as string;
    return Object.entries(args ?? {}).reduce(
      (result, [name, value]) => result.replace(`{${name}}`, String(value)),
      text,
    );
  },
} as unknown as I18nService<I18nTranslations>;

const STORE = { name: '碧露 信義店', currency: 'TWD' };

const material = (overrides: object = {}) => ({
  id: 'material-milk',
  recipeId: 'latte',
  ingredientId: 'milk',
  ingredientName: { 'zh-TW': '鮮奶', en: 'Milk' },
  unitCode: 'MLT' as const,
  requiredQuantity: '200.000',
  approximatePieces: null,
  unitPrice: 0.1,
  cost: 20,
  sortOrder: 0,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
  ...overrides,
});

const recipeOf = (overrides: Partial<PdfRecipe> = {}): PdfRecipe => ({
  id: 'latte',
  organizationId: 'org-1',
  menuItemId: 'latte-item',
  menuItemName: { 'zh-TW': '拿鐵' },
  modifierId: null,
  name: { 'zh-TW': '拿鐵', en: 'Latte' },
  recipeYield: 2,
  recipeYieldQuantity: '500.000',
  recipeYieldUnitCode: 'MLT',
  shelfLifeDays: 3,
  recipeInstructions: [
    { 'zh-TW': '萃取濃縮咖啡', en: 'Pull the espresso' },
    { 'zh-TW': '蒸奶後倒入', en: 'Steam the milk and pour' },
  ],
  cost: 30,
  price: 120,
  recipeIngredients: [
    material(),
    material({
      id: 'material-beans',
      ingredientId: 'beans',
      ingredientName: { 'zh-TW': '咖啡豆' },
      unitCode: 'GRM',
      requiredQuantity: '18.000',
      unitPrice: 0.5556,
      cost: 10,
    }),
  ],
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
  ...overrides,
});

const withoutPurchasing = ({ cost: _cost, ...rest }: PdfRecipe): PdfRecipe => ({
  ...rest,
  recipeIngredients: rest.recipeIngredients.map(
    ({ cost: _materialCost, unitPrice: _unitPrice, ...entry }) => entry,
  ),
});

const recordText = () => {
  const original = PDFDocument.prototype.text;
  const drawn: string[] = [];
  vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
    this: PDFKit.PDFDocument,
    text: string,
    ...rest: unknown[]
  ) {
    drawn.push(text);
    return original.call(this, text, ...rest);
  } as never);
  return drawn;
};

const pageCount = (pdf: Buffer) =>
  Number(/\/Type \/Pages\n\/Count (\d+)\n/.exec(pdf.toString('latin1'))?.[1]);

describe('RecipePdfService', () => {
  const service = new RecipePdfService(i18n);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws an A4 recipe with yield, shelf life, materials, costs, margin and numbered steps', async () => {
    const drawn = recordText();

    const pdf = await service.render(STORE, [recipeOf()], true, 'zh-TW');
    const raw = pdf.toString('latin1');

    expect(raw.startsWith('%PDF-1.4\n')).toBe(true);
    expect(raw).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(pageCount(pdf)).toBe(1);
    expect(drawn).toEqual(
      expect.arrayContaining([
        '碧露 信義店',
        '菜單品項',
        '拿鐵',
        '份數：2',
        '產量：500 mL',
        '保存天數：3 天（製作當天算第 1 天）',
        '總成本：$30',
        '每份成本：$15',
        '售價：$120',
        '毛利率：87.5%',
        '材料',
        '用量',
        '單價',
        '小計',
        '鮮奶',
        '200 mL',
        '$0.1/mL',
        '$20',
        '咖啡豆',
        '18 g',
        '$0.5556/g',
        '$10',
        '製作步驟',
        '1.',
        '萃取濃縮咖啡',
        '2.',
        '蒸奶後倒入',
      ]),
    );
  });

  it('leaves out every cost, price and margin without purchasing access', async () => {
    const drawn = recordText();

    await service.render(
      STORE,
      [withoutPurchasing(recipeOf())],
      false,
      'zh-TW',
    );

    expect(drawn).toEqual(
      expect.arrayContaining(['鮮奶', '200 mL', '製作步驟', '萃取濃縮咖啡']),
    );
    for (const label of [
      '總成本',
      '每份成本',
      '售價',
      '毛利率',
      '單價',
      '小計',
    ])
      expect(drawn.some((text) => text.includes(label))).toBe(false);
    expect(drawn.some((text) => text.includes('$'))).toBe(false);
  });

  it.each([
    ['zh-TW', '160 g\n約 3 顆'],
    ['en', '160 g\napprox. 3 eggs'],
  ] as const)(
    'adds the approximate number of pieces under the quantity in %s',
    async (lang, expected) => {
      const drawn = recordText();

      await service.render(
        STORE,
        [
          recipeOf({
            recipeIngredients: [
              material({
                approximatePieces: {
                  count: 3,
                  unitText: { 'zh-TW': '顆', en: 'eggs' },
                },
                requiredQuantity: '160.000',
                unitCode: 'GRM',
              }),
            ],
          }),
        ],
        true,
        lang,
      );

      expect(drawn).toEqual(expect.arrayContaining(expected.split('\n')));
    },
  );

  it('shows unknown costs as dashes and skips price and margin on non-menu recipes', async () => {
    const drawn = recordText();

    await service.render(
      STORE,
      [
        recipeOf({
          menuItemId: null,
          menuItemName: null,
          price: null,
          cost: null,
          recipeYieldQuantity: null,
          recipeYieldUnitCode: null,
          shelfLifeDays: null,
          recipeInstructions: null,
          recipeIngredients: [material({ unitPrice: null, cost: null })],
        }),
      ],
      true,
      'en',
    );

    expect(drawn).toEqual(
      expect.arrayContaining([
        'House-made ingredients',
        'Total cost: —',
        'Cost per serving: —',
      ]),
    );
    expect(drawn.some((text) => text.startsWith('Price:'))).toBe(false);
    expect(drawn.some((text) => text.startsWith('Gross margin:'))).toBe(false);
    expect(drawn.some((text) => text.startsWith('Yield:'))).toBe(false);
    expect(drawn.some((text) => text.startsWith('Shelf life'))).toBe(false);
    expect(drawn).not.toContain('Instructions');
  });

  it('groups the book into menu items, options and house-made ingredients, sorted by name, one recipe per page', async () => {
    const drawn = recordText();
    const book = [
      recipeOf({ id: 'syrup', menuItemId: null, name: { en: 'Syrup' } }),
      recipeOf({ id: 'mocha', name: { en: 'Mocha' } }),
      recipeOf({
        id: 'oat',
        menuItemId: null,
        modifierId: 'oat-milk',
        name: { en: 'Oat milk' },
      }),
      recipeOf({ id: 'americano', name: { en: 'Americano' } }),
      recipeOf({ id: 'cream', menuItemId: null, name: { en: 'Cream' } }),
    ];

    const pdf = await service.render(STORE, book, true, 'en');

    expect(pageCount(pdf)).toBe(5);
    const names = ['Americano', 'Mocha', 'Oat milk', 'Cream', 'Syrup'];
    expect(drawn.filter((text) => names.includes(text))).toEqual(names);
    expect(
      drawn.filter((text) =>
        ['Menu items', 'Options', 'House-made ingredients'].includes(text),
      ),
    ).toEqual([
      'Menu items',
      'Menu items',
      'Options',
      'House-made ingredients',
      'House-made ingredients',
    ]);
  });

  it('prints a note when the book has no recipes', async () => {
    const drawn = recordText();

    const pdf = await service.render(STORE, [], true, 'zh-TW');

    expect(pageCount(pdf)).toBe(1);
    expect(drawn).toEqual(
      expect.arrayContaining(['碧露 信義店', '食譜', '目前沒有食譜']),
    );
  });

  it('refuses characters no bundled font can print', async () => {
    const error: unknown = await service
      .render(
        STORE,
        [recipeOf({ recipeInstructions: [{ 'zh-TW': '\u{1FAE0}' }] })],
        true,
        'zh-TW',
      )
      .catch((caught: unknown) => caught);

    expect((error as HttpException).getStatus()).toBe(400);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'recipePdfUnsupportedCharacter',
    });
  });
});
