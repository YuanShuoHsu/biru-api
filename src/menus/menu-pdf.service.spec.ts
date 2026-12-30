import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import type { HttpException } from '@nestjs/common';
import { create as createFont, type Font } from 'fontkit';
import { I18nContext, type I18nService } from 'nestjs-i18n';
import PDFDocument from 'pdfkit';

import { languagesEnum } from '../db/schema/enums.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { UNDERIVABLE_LABELS } from '../inventory/recipe-labels.js';

import type { OrderMenuResponseDto } from './dto/order-menu-response.dto.js';
import { MENU_PDF_FONT_FAMILIES } from './menu-pdf-layout.js';
import { MenuPdfService } from './menu-pdf.service.js';
import type { PublicMenusService } from './menus-public.service.js';

const translationsOf = (lang: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${lang}/common.json`, import.meta.url),
      'utf8',
    ),
  ) as Record<string, unknown>;

const t = vi.fn(
  (key: string, { lang, args }: { lang: string; args?: object }) =>
    Object.entries(args ?? {}).reduce(
      (text, [name, value]) => text.replace(`{${name}}`, String(value)),
      key
        .split('.')
        .slice(1)
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown>)[part],
          translationsOf(lang),
        ) as string,
    ),
);
const i18n = { t } as unknown as I18nService<I18nTranslations>;

const fontsOf = (family: string) =>
  ['Regular', 'Bold'].map(
    (weight) =>
      createFont(readFileSync(`assets/fonts/${family}-${weight}.ttf`)) as Font,
  );

const menuOf = (sections: { name: string; items: number }[]) =>
  ({
    currency: 'TWD',
    sections: sections.map(({ name, items }) => ({
      name,
      description: null,
      menuItems: Array.from({ length: items }, (_, index) => ({
        name: `${name} ${index + 1}`,
        description: '冷萃麥茶加氣泡水，上層鋪咖啡奶蓋。',
        offers: [{ price: '140.00' }],
        excludedModifierIds: [],
        labels: UNDERIVABLE_LABELS,
        comboGroups: [],
        modifierGroups: [
          {
            displayName: '辣度',
            modifiers: [
              {
                id: 'not-spicy',
                displayName: '不辣',
                priceAdjustment: null,
                labels: UNDERIVABLE_LABELS,
              },
              {
                id: 'extra-spicy',
                displayName: '大辣',
                priceAdjustment: '10.00',
                labels: UNDERIVABLE_LABELS,
              },
            ],
          },
        ],
        addOns: [
          {
            menuItems: [
              { id: 'noodle', name: '加麵', offers: [{ price: '20.00' }] },
            ],
          },
        ],
      })),
    })),
  }) as unknown as OrderMenuResponseDto;

const contentOf = (pdf: Buffer) => {
  const raw = pdf.toString('latin1');
  return [...raw.matchAll(/stream\r?\n/g)]
    .map(({ index }, i, all) => {
      const start = index + all[i][0].length;
      const body = pdf.subarray(start, raw.indexOf('endstream', start));
      try {
        return inflateSync(body).toString('latin1');
      } catch {
        return '';
      }
    })
    .join('\n');
};

const responseOf = (error: unknown) =>
  [
    (error as HttpException).getStatus(),
    (error as HttpException).getResponse(),
  ] as const;

const mm = (value: number) => (value * 72) / 25.4;
const COLUMN_WIDTH = (595.28 - mm(40) - mm(12)) / 2;
const COLUMN_RIGHTS = [mm(20) + COLUMN_WIDTH, 595.28 - mm(20)];

const recordText = () => {
  const original = PDFDocument.prototype.text;
  const pages: PDFKit.PDFPage[] = [];
  const drawn: {
    text: string;
    page: number;
    column: number;
    x: number;
    y: number;
    right: number;
    bottom: number;
  }[] = [];
  vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
    this: PDFKit.PDFDocument,
    text: string,
    x: number,
    y: number,
    options?: PDFKit.Mixins.TextOptions,
  ) {
    if (!pages.includes(this.page)) pages.push(this.page);
    drawn.push({
      text,
      page: pages.indexOf(this.page),
      column: x < COLUMN_RIGHTS[0] ? 0 : 1,
      x,
      y,
      right: x + this.widthOfString(text, options),
      bottom: y + this.currentLineHeight(true),
    });
    return original.call(this, text, x, y, options);
  } as never);

  const lines = (column: number, page = 0) => {
    const rows = new Map<number, typeof drawn>();
    for (const entry of drawn.filter(
      (run) => run.column === column && run.page === page,
    ))
      rows.set(entry.y, [...(rows.get(entry.y) ?? []), entry]);
    return [...rows]
      .sort(([a], [b]) => a - b)
      .map(([y, runs]) => ({
        y,
        text: runs
          .sort((a, b) => a.x - b.x)
          .map(({ text }) => text)
          .join(''),
      }));
  };
  return { drawn, lines };
};

describe('MenuPdfService', () => {
  const publicMenusService = { findOrderMenu: vi.fn() };
  const findFirst = vi.fn();
  const service = new MenuPdfService(
    { query: { organization: { findFirst } } } as unknown as DrizzleDB,
    i18n,
    publicMenusService as unknown as PublicMenusService,
  );

  beforeEach(() => {
    findFirst.mockResolvedValue({ name: '碧露 信義店' });
  });

  const renderedOptions = async () => {
    const translate = vi.spyOn(service['i18n'], 't');
    await service.orderMenu('org-1', 'zh-TW');
    return Object.fromEntries(
      translate.mock.calls
        .filter(([key]) => key === 'common.menus.pdf.option')
        .map(([, options]) => {
          const { name, values } = (options?.args ?? {}) as {
            name: string;
            values: string;
          };
          return [name, values];
        }),
    );
  };

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('draws the order menu on one A4 page in CMYK with the font embedded', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([
        { name: '飲品', items: 3 },
        { name: '甜點', items: 2 },
      ]),
    );

    const pdf = await service.orderMenu('org-1', 'zh-TW');
    const raw = pdf.toString('latin1');
    const content = contentOf(pdf);

    expect(publicMenusService.findOrderMenu).toHaveBeenCalledWith(
      'org-1',
      'zh-TW',
    );
    expect(raw.startsWith('%PDF-')).toBe(true);
    expect(raw).toMatch(/\/Type \/Pages\n\/Count 1\n/);
    expect(raw).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(raw).toContain('/FontFile2');
    expect(content).toContain('/DeviceCMYK cs\n0.04 0.03 0.07 0 scn');
    expect(content).toContain('/DeviceCMYK cs\n0.62 0.36 0.31 0.25 scn');
    expect(content).toContain('/DeviceCMYK CS\n0.62 0.36 0.31 0.25 SCN');
    expect(content).not.toContain('DeviceRGB');
  });

  it('draws the logo mark in the brand CMYK colors left of the store name', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([{ name: '飲品', items: 1 }]),
    );
    const { drawn } = recordText();

    const content = contentOf(await service.orderMenu('org-1', 'zh-TW'));

    for (const cmyk of [
      '0.62 0.36 0.31 0.25',
      '0.04 0.03 0.07 0',
      '0.17 0.4 0.67 0.07',
      '0.33 0.36 0.47 0.06',
      '0.58 0.52 0.55 0.3',
      '0.67 0.6 0.58 0.45',
      '0.13 0.26 0.27 0',
      '0.53 0.27 0.36 0.1',
      '0.8 0.57 0.5 0.55',
      '0.22 0.38 0.35 0.05',
      '0 0 0 0',
    ])
      expect(content).toContain(`/DeviceCMYK cs\n${cmyk} scn`);
    expect(content).toMatch(/\nf\*\n/);
    expect(content).not.toContain('DeviceRGB');
    expect(drawn.find(({ text }) => text.startsWith('碧'))?.x).toBeCloseTo(
      mm(20 + 26 + 6),
    );
  });

  it('centers the title on the logo mark until a wrapped title outgrows it', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([{ name: '飲品', items: 1 }]),
    );
    const titleTop = async (name: string) => {
      findFirst.mockResolvedValue({ name });
      const { drawn } = recordText();
      await service.orderMenu('org-1', 'zh-TW');
      vi.restoreAllMocks();
      return Math.min(
        ...drawn.filter(({ text }) => name.includes(text)).map(({ y }) => y),
      );
    };

    expect(await titleTop('碧露 信義店')).toBeGreaterThan(mm(16));
    expect(await titleTop('碧露 信義店 松山文創園區 南港展覽館')).toBeCloseTo(
      mm(16),
    );
  });

  it('marks the file as PDF/X-1a:2003 for the FOGRA39 printing condition', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([{ name: '飲品', items: 2 }]),
    );

    const raw = (await service.orderMenu('org-1', 'zh-TW')).toString('latin1');
    const infoValue = (key: string) => {
      const [, id] = new RegExp(`/${key} (\\d+) 0 R`).exec(raw) ?? [];
      return new RegExp(`\\n${id} 0 obj\\n(.*)\\nendobj`).exec(raw)?.[1];
    };

    expect(raw.startsWith('%PDF-1.4\n')).toBe(true);
    expect(raw).toContain(
      [
        '/OutputIntents [<<',
        '/Type /OutputIntent',
        '/S /GTS_PDFX',
        '/OutputConditionIdentifier (FOGRA39)',
        '/RegistryName (http://www.color.org)',
      ].join('\n'),
    );
    expect(raw).not.toContain('/DestOutputProfile');
    expect(infoValue('GTS_PDFXVersion')).toBe('(PDF/X-1a:2003)');
    expect(infoValue('Trapped')).toBe('/False');
    expect(infoValue('Title')).toBeDefined();
    expect(infoValue('ModDate')).toBe(infoValue('CreationDate'));
    expect(raw).toMatch(/\/ID \[<[0-9a-f]+> <[0-9a-f]+>\]/);
    expect(raw).toContain('/TrimBox [0 0 595.28 841.89]');
    expect(raw).not.toContain('/UserUnit');
    expect(raw).not.toContain('DeviceRGB');
    expect(raw).not.toContain('/ExtGState');
    expect(raw).not.toContain('/Annots');
    expect(raw).not.toContain('/Group');
    expect(raw).not.toContain('/JavaScript');
  });

  it('continues a menu that does not fit on one page on more pages without splitting an item', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([
        { name: '飲品', items: 40 },
        { name: '甜點', items: 2 },
      ]),
    );
    const { drawn, lines } = recordText();

    const raw = (await service.orderMenu('org-1', 'zh-TW')).toString('latin1');

    const pageCount = Number(/\/Type \/Pages\n\/Count (\d+)\n/.exec(raw)?.[1]);
    expect(pageCount).toBeGreaterThan(1);
    expect(raw.match(/\/TrimBox \[0 0 595\.28 841\.89\]/g)).toHaveLength(
      pageCount,
    );
    const names = [
      ...Array.from({ length: 40 }, (_, index) => `飲品 ${index + 1}`),
      '甜點 1',
      '甜點 2',
    ];
    expect(
      drawn.map(({ text }) => text).filter((text) => names.includes(text)),
    ).toEqual(names);

    for (let page = 0; page < pageCount; page += 1) {
      const runs = drawn.filter((run) => run.page === page);
      const texts = runs.map(({ text }) => text);
      expect(texts).toContain('BIRU COFFEE');
      expect(texts).toContain('價格以新台幣計');
      expect(texts).toContain(`${page + 1} / ${pageCount}`);

      const footerY = runs.find(({ text }) => text === '價格以新台幣計')!.y;
      const contentBottom = Math.max(
        ...runs.filter(({ y }) => y < footerY).map(({ bottom }) => bottom),
      );
      expect(contentBottom).toBeLessThanOrEqual(footerY - mm(8) + 0.01);
    }

    const headerBottom = drawn.find(({ text }) => text === '飲品')!.y;
    for (const [page, column] of [
      [0, 1],
      [1, 0],
    ]) {
      const [heading, item] = lines(column, page)
        .filter(({ y }) => y >= headerBottom - 0.01)
        .map(({ text }) => text);
      expect(heading).toBe('飲品（續）');
      expect(item).toMatch(/^飲品 \d+140$/);
    }
    expect(drawn.filter(({ text }) => text === '甜點')).toHaveLength(1);
    expect(drawn.filter(({ text }) => text.startsWith('辣度：'))).toHaveLength(
      2,
    );
  });

  it('continues an item taller than a column line by line in the next column', async () => {
    const menu = menuOf([{ name: '飲品', items: 1 }]);
    const steps = Array.from({ length: 120 }, (_, index) => `第${index}行`);
    menu.sections[0].menuItems[0].description = steps.join('\n');
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { drawn, lines } = recordText();

    await service.orderMenu('org-1', 'zh-TW');

    expect(
      drawn.map(({ text }) => text).filter((text) => steps.includes(text)),
    ).toEqual(steps);
    expect(lines(1).map(({ text }) => text)).toContain('飲品（續）');
    const footerY = drawn.find(({ text }) => text === '價格以新台幣計')!.y;
    expect(
      Math.max(
        ...drawn.filter(({ y }) => y < footerY).map(({ bottom }) => bottom),
      ),
    ).toBeLessThanOrEqual(footerY - mm(8) + 0.01);
  });

  it.each(languagesEnum.enumValues)(
    'embeds the font of a %s menu',
    async (lang) => {
      publicMenusService.findOrderMenu.mockResolvedValue(
        menuOf([{ name: '飲品', items: 1 }]),
      );

      const raw = (await service.orderMenu('org-1', lang)).toString('latin1');

      expect(raw).toContain(`+${MENU_PDF_FONT_FAMILIES[lang]}-Regular`);
      expect(raw).toContain(`+${MENU_PDF_FONT_FAMILIES[lang]}-Bold`);
    },
  );

  it('answers 404 for a store without a menu', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(null);

    const error: unknown = await service
      .orderMenu('org-1', 'en')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      404,
      expect.objectContaining({ code: 'menuNotFound' }),
    ]);
  });

  it('prints the option lines every item of a section shares once after its items', async () => {
    const menu = menuOf([
      { name: '義大利麵', items: 2 },
      { name: '甜點', items: 1 },
    ]);
    const [, pasta] = menu.sections[0].menuItems;
    pasta.addOns = [
      {
        menuItems: [{ id: 'egg', name: '加蛋', offers: [{ price: '15.00' }] }],
      },
    ] as unknown as typeof pasta.addOns;
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { lines } = recordText();

    await service.orderMenu('org-1', 'zh-TW');

    const texts = (column: number) => lines(column).map(({ text }) => text);
    const pastaLines = texts(0);
    const heading = pastaLines.indexOf('義大利麵');
    expect(pastaLines.slice(heading, heading + 10)).toEqual([
      '義大利麵',
      '義大利麵 1140',
      '冷萃麥茶加氣泡水，上層鋪咖啡奶蓋。',
      '加購：加麵\u00a0+20',
      '標示資料不完整',
      '義大利麵 2140',
      '冷萃麥茶加氣泡水，上層鋪咖啡奶蓋。',
      '加購：加蛋\u00a0+15',
      '標示資料不完整',
      '辣度：不辣・大辣\u00a0+10',
    ]);
    const dessertLines = texts(1);
    const dessert = dessertLines.indexOf('甜點');
    expect(dessertLines.slice(dessert, dessert + 5)).toEqual([
      '甜點',
      '甜點 1140',
      '冷萃麥茶加氣泡水，上層鋪咖啡奶蓋。',
      '辣度：不辣・大辣\u00a0+10',
      '加購：加麵\u00a0+20',
    ]);
  });

  it('wraps long text within its column', async () => {
    const menu = menuOf([{ name: '飲品', items: 2 }]);
    menu.sections[0].menuItems[0].description =
      'Cold brew barley tea topped with sparkling water and a silky coffee milk foam, served iced only. 冷萃麥茶加氣泡水，上層鋪咖啡奶蓋。僅供冷飲，不提供熱飲。';
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { drawn, lines } = recordText();

    await service.orderMenu('org-1', 'zh-TW');

    const description = lines(0).filter(({ text }) =>
      /Cold|barley|foam|iced|冷萃|熱飲/.test(text),
    );
    expect(description.length).toBeGreaterThan(2);
    expect(description.map(({ text }) => text).join(' ')).toContain(
      'served iced only.',
    );
    for (const { text } of description) expect(text).not.toMatch(/^ | $/);
    const sectionTop = drawn.find(({ text }) => text === '飲品')?.y ?? 0;
    for (const { column, right } of drawn.filter(({ y }) => y >= sectionTop))
      expect(right).toBeLessThanOrEqual(COLUMN_RIGHTS[column] + 0.01);
  });

  it('keeps every line it draws above the footer when the page is nearly full', async () => {
    const render = async (items: number) => {
      publicMenusService.findOrderMenu.mockResolvedValue(
        menuOf([
          { name: '飲品', items },
          { name: '甜點', items },
        ]),
      );
      return service.orderMenu('org-1', 'zh-TW');
    };
    const pageCountOf = (pdf: Buffer) =>
      Number(/\/Count (\d+)\n/.exec(pdf.toString('latin1'))?.[1]);
    let items = 1;
    while (pageCountOf(await render(items + 1)) === 1) items += 1;
    const { drawn } = recordText();

    await render(items);

    const footerY = Math.max(...drawn.map(({ y }) => y));
    const content = drawn.filter(({ y }) => y < footerY);
    expect(
      Math.max(...content.map(({ bottom }) => bottom)),
    ).toBeLessThanOrEqual(footerY - mm(8) + 0.01);
  });

  it('draws each character the language font lacks with the first font that has it', async () => {
    const menu = menuOf([{ name: '飲品', items: 2 }]);
    const [first] = menu.sections[0].menuItems;
    first.name = '碧露咖啡';
    first.addOns = [
      {
        menuItems: [
          { id: 'mushroom', name: '加野菇', offers: [{ price: '20.00' }] },
        ],
      },
    ] as unknown as typeof first.addOns;
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { lines } = recordText();

    const pdf = await service.orderMenu('org-1', 'ko');
    const raw = pdf.toString('latin1');
    const glyphIds = [...contentOf(pdf).matchAll(/^\[(.*)\] TJ$/gm)]
      .flatMap(([, array]) => [...array.matchAll(/<([0-9a-f]+)>/g)])
      .flatMap(([, hex]) => hex.match(/.{4}/g) ?? []);

    expect(raw).toContain('+NotoSansKR-Regular');
    expect(raw).toContain('+NotoSansTC-Regular');
    expect(glyphIds.length).toBeGreaterThan(0);
    expect(glyphIds).not.toContain('0000');
    expect(lines(0).map(({ text }) => text)).toEqual(
      expect.arrayContaining(['碧露咖啡140', '추가 구매: 加野菇\u00a0+20']),
    );
  });

  it('breaks Korean text only between words', async () => {
    const addOns = ['면 추가', '버섯 추가', '베이컨 추가 많이', '치킨 추가'];
    const menu = menuOf([{ name: '파스타', items: 1 }]);
    const [pasta] = menu.sections[0].menuItems;
    pasta.addOns = [
      {
        menuItems: addOns.map((name) => ({
          id: name,
          name,
          offers: [{ price: '20.00' }],
        })),
      },
    ] as unknown as typeof pasta.addOns;
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { lines } = recordText();

    await service.orderMenu('org-1', 'ko');

    const texts = lines(0).map(({ text }) => text);
    const start = texts.findIndex((text) => text.startsWith('추가 구매'));
    const note = texts.slice(start, start + 2);
    expect(note[1]).toMatch(/^\p{Script=Hangul}/u);
    const words = note.flatMap((text) => text.split(/[ ,:\u00a0]+/));
    for (const name of addOns.flatMap((addOn) => addOn.split(' ')))
      expect(words).toContain(name);
  });

  it('draws CR LF and tabs as line breaks and spaces, and keeps a blank line', async () => {
    const menu = menuOf([{ name: '飲品', items: 1 }]);
    menu.sections[0].menuItems[0].description =
      'Iced\tonly\r\nNo sugar\u0007\r\rAsk staff';
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { drawn, lines } = recordText();

    await service.orderMenu('org-1', 'en');

    const texts = lines(0);
    const yOf = (text: string) =>
      texts.find((line) => line.text === text)?.y ?? Number.NaN;
    const lineHeight =
      drawn.find(({ text }) => text === 'Iced only')!.bottom - yOf('Iced only');
    expect(yOf('No sugar') - yOf('Iced only')).toBeCloseTo(lineHeight);
    expect(yOf('Ask staff') - yOf('No sugar')).toBeCloseTo(lineHeight * 2);
  });

  it('refuses text no font can draw and names only those characters', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string, { args }: { args: object }) =>
        `${key} ${JSON.stringify(args)}`,
    } as unknown as I18nContext);
    const menu = menuOf([{ name: '飲品', items: 1 }]);
    menu.sections[0].menuItems[0].name = '拿鐵 \u{1F600} 好喝 \u{1F600}';
    publicMenusService.findOrderMenu.mockResolvedValue(menu);

    const error: unknown = await service
      .orderMenu('org-1', 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      400,
      expect.objectContaining({
        code: 'menuPdfUnsupportedCharacter',
        message: `common.menus.menuPdfUnsupportedCharacter ${JSON.stringify({ text: '\u{1F600}' })}`,
      }),
    ]);
  });

  it('lists an add-on reached twice once and skips option groups without options', async () => {
    const menu = menuOf([{ name: '義大利麵', items: 1 }]);
    const [item] = menu.sections[0].menuItems;
    item.modifierGroups.push({
      displayName: '醬料',
      modifiers: [],
    } as unknown as (typeof item.modifierGroups)[number]);
    item.addOns.push({
      menuItems: [
        { id: 'noodle', name: '加麵', offers: [{ price: '20.00' }] },
        { id: 'egg', name: '加蛋', offers: [{ price: '15.00' }] },
      ],
    } as unknown as (typeof item.addOns)[number]);
    publicMenusService.findOrderMenu.mockResolvedValue(menu);

    expect(await renderedOptions()).toEqual({
      辣度: '不辣・大辣\u00a0+10',
      加購: '加麵\u00a0+20・加蛋\u00a0+15',
    });
  });

  const comboMenu = () => {
    const menu = menuOf([{ name: '套餐', items: 1 }]);
    const [combo] = menu.sections[0].menuItems;
    const milk = {
      ...UNDERIVABLE_LABELS,
      allergens: ['Milk'],
      complete: true,
      derivable: true,
    };
    combo.modifierGroups = [];
    combo.addOns = [
      {
        menuItems: [
          {
            id: 'cake',
            name: '蛋糕',
            addOnPrice: '60.00',
            offers: [{ price: '90.00' }],
          },
        ],
      },
    ] as unknown as typeof combo.addOns;
    combo.comboGroups = [
      {
        displayName: '主餐',
        minSelectionCount: 1,
        menuItems: [
          {
            id: 'pasta',
            name: '培根麵',
            surcharge: '220.00',
            labels: { ...milk, animalOrigins: { pork: ['TW'] } },
          },
          {
            id: 'steak',
            name: '牛排',
            surcharge: '420.00',
            labels: UNDERIVABLE_LABELS,
          },
        ],
      },
      {
        displayName: '甜點',
        minSelectionCount: 0,
        menuItems: [
          {
            id: 'pudding',
            name: '布丁',
            surcharge: '50.00',
            labels: milk,
          },
        ],
      },
    ] as unknown as typeof combo.comboGroups;
    return menu;
  };

  it('prints the starting price of a set meal and what each choice adds to it', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(comboMenu());
    const { drawn } = recordText();

    expect(await renderedOptions()).toEqual({
      主餐: '培根麵・牛排\u00a0+200',
      甜點: '布丁\u00a0+50',
      加購: '蛋糕\u00a0+60',
    });
    expect(drawn.map(({ text }) => text)).toContain('360 起');
  });

  it('prints a fixed set meal price without marking it as a starting price', async () => {
    const menu = comboMenu();
    const [combo] = menu.sections[0].menuItems;
    combo.comboGroups = [
      {
        ...combo.comboGroups[0],
        menuItems: [combo.comboGroups[0].menuItems[0]],
      },
    ];
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const { drawn } = recordText();

    await service.orderMenu('org-1', 'zh-TW');

    expect(drawn.map(({ text }) => text)).toContain('360');
  });

  it('labels a set meal without its own recipe by its choices, joining choices with the same labels', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(comboMenu());
    const { drawn } = recordText();

    await service.orderMenu('org-1', 'zh-TW');

    const text = drawn.map((run) => run.text).join('');
    expect(text).toContain(
      '過敏原：牛奶、羊奶（培根麵、布丁）；標示資料不完整（牛排）豬肉產地：台灣（培根麵）',
    );
  });

  it('leaves out options the item excludes or that miss their required options', async () => {
    const menu = menuOf([{ name: '飲品', items: 1 }]);
    const [item] = menu.sections[0].menuItems;
    item.modifierGroups = [
      {
        displayName: '冰量',
        modifiers: [
          {
            id: 'ice',
            displayName: '正常冰',
            priceAdjustment: null,
            labels: UNDERIVABLE_LABELS,
          },
          {
            id: 'no-ice',
            displayName: '去冰',
            priceAdjustment: null,
            labels: UNDERIVABLE_LABELS,
          },
        ],
      },
      {
        displayName: '溫度',
        modifiers: [
          {
            id: 'hot',
            displayName: '熱',
            priceAdjustment: null,
            labels: UNDERIVABLE_LABELS,
          },
        ],
      },
      {
        displayName: '奶蓋',
        modifiers: [
          {
            id: 'foam',
            displayName: '加奶蓋',
            priceAdjustment: '15.00',
            labels: UNDERIVABLE_LABELS,
          },
          {
            id: 'extra-foam',
            displayName: '雙倍奶蓋',
            priceAdjustment: '25.00',
            requiredModifiersMissing: true,
            labels: UNDERIVABLE_LABELS,
          },
        ],
      },
    ] as unknown as typeof item.modifierGroups;
    item.excludedModifierIds = ['no-ice', 'hot'];
    publicMenusService.findOrderMenu.mockResolvedValue(menu);

    expect(await renderedOptions()).toEqual({
      冰量: '正常冰',
      奶蓋: '加奶蓋\u00a0+15',
      加購: '加麵\u00a0+20',
    });
  });

  const labeledMenu = (bacon: string) => {
    const menu = menuOf([{ name: '義大利麵', items: 1 }]);
    const [pasta] = menu.sections[0].menuItems;
    pasta.addOns = [];
    pasta.labels = {
      animalOrigins: { pork: ['US'] },
      geneticallyModified: false,
      allergens: ['Egg'],
      vegetarianCategory: null,
      derivable: true,
      complete: true,
    };
    pasta.modifierGroups = [
      {
        displayName: '配料',
        modifiers: [
          {
            id: 'bacon',
            displayName: bacon,
            priceAdjustment: '30.00',
            labels: {
              animalOrigins: { pork: ['CA', 'US'] },
              geneticallyModified: true,
              allergens: ['Soybean'],
              vegetarianCategory: null,
              derivable: true,
              complete: true,
            },
          },
          {
            id: 'cheese',
            displayName: '加起司',
            priceAdjustment: '20.00',
            labels: UNDERIVABLE_LABELS,
          },
        ],
      },
    ] as unknown as typeof pasta.modifierGroups;
    return menu;
  };

  const recordSizes = () => {
    const original = PDFDocument.prototype.text;
    const drawn: { text: string; size: number }[] = [];
    vi.spyOn(PDFDocument.prototype, 'text').mockImplementation(function (
      this: PDFKit.PDFDocument & { _fontSize: number },
      text: string,
      x: number,
      y: number,
      options?: PDFKit.Mixins.TextOptions,
    ) {
      drawn.push({ text, size: this._fontSize });
      return original.call(this, text, x, y, options);
    } as never);
    return drawn;
  };

  it('prints pork origins and GMO at legal size, marking what only an option adds, after allergens', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(labeledMenu('加培根'));
    const drawn = recordSizes();

    await service.orderMenu('org-1', 'zh-TW');

    const texts = drawn.map(({ text }) => text);
    const allergens = texts.indexOf('過敏原：蛋；大豆（加培根）');
    expect(allergens).toBeGreaterThan(
      texts.indexOf('配料：加培根\u00a0+30・加起司\u00a0+20'),
    );
    expect(drawn.slice(allergens + 1, allergens + 3)).toEqual([
      { text: '豬肉產地：美國；加拿大（加培根）', size: mm(4) },
      { text: '含基因改造（加培根）', size: mm(4) },
    ]);
  });

  it('adds the Chinese original of legal labels to other languages, with Chinese option names', async () => {
    publicMenusService.findOrderMenu.mockImplementation((_id, lang: string) =>
      Promise.resolve(labeledMenu(lang === 'zh-TW' ? '加培根' : 'Bacon')),
    );
    const { lines } = recordText();

    await service.orderMenu('org-1', 'en');

    const texts = lines(0).map(({ text }) => text);
    expect(texts).toEqual(
      expect.arrayContaining([
        'Allergens: Eggs; Soybeans (Bacon)',
        'Pork origin: United States; Canada (Bacon)',
        'Contains GMO (Bacon)',
        '豬肉產地：美國；加拿大（加培根）',
        '含基因改造（加培根）',
      ]),
    );
    expect(publicMenusService.findOrderMenu).toHaveBeenCalledWith(
      'org-1',
      'zh-TW',
    );
  });

  it('says the labels are incomplete for items and options whose ingredients are not all labeled', async () => {
    const menu = labeledMenu('加培根');
    const [pasta] = menu.sections[0].menuItems;
    pasta.labels.complete = false;
    const incompleteOption = labeledMenu('加培根');
    incompleteOption.sections[0].menuItems[0].modifierGroups[0].modifiers[0].labels.complete = false;
    const { drawn } = recordText();

    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    await service.orderMenu('org-1', 'zh-TW');
    publicMenusService.findOrderMenu.mockResolvedValue(incompleteOption);
    await service.orderMenu('org-1', 'zh-TW');

    const text = drawn.map((run) => run.text).join('');
    expect(text).toContain(
      '過敏原：蛋；大豆（加培根）；標示資料不完整豬肉產地',
    );
    expect(text).toContain(
      '過敏原：蛋；大豆（加培根）；標示資料不完整（加培根）',
    );
  });

  it('prints only that the labels are incomplete for items without a recipe', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([{ name: '甜點', items: 1 }]),
    );
    const translate = vi.spyOn(service['i18n'], 't');

    await service.orderMenu('org-1', 'zh-TW');

    expect(
      new Set(
        translate.mock.calls
          .map(([key]) => key)
          .filter((key) =>
            /Origin|allergenList|geneticallyModified|incomplete|vegetarian/.test(
              key,
            ),
          ),
      ),
    ).toEqual(new Set(['common.menus.pdf.incomplete']));
  });

  const recordChilies = () => {
    const original = PDFDocument.prototype.path;
    const chilies: { x: number; y: number }[] = [];
    vi.spyOn(PDFDocument.prototype, 'path').mockImplementation(function (
      this: PDFKit.PDFDocument & { _ctm: number[] },
      path: string,
    ) {
      // 每顆辣椒畫果身、蒂頭和梗三條路徑，只數果身
      if (path.startsWith('M12.6 4.6'))
        chilies.push({ x: this._ctm[4], y: this._ctm[5] });
      return original.call(this, path);
    } as never);
    return chilies;
  };

  it('draws one chili per fixed spice level right of the item name and a legend of the levels used', async () => {
    const menu = menuOf([{ name: '炒麵', items: 3 }]);
    const [medium, mild, notSpicy] = menu.sections[0].menuItems;
    medium.fixedSpiceLevel = 'MediumSpicy';
    mild.fixedSpiceLevel = 'MildSpicy';
    notSpicy.fixedSpiceLevel = 'NotSpicy';
    publicMenusService.findOrderMenu.mockResolvedValue(menu);
    const chilies = recordChilies();
    const { drawn } = recordText();

    await service.orderMenu('org-1', 'zh-TW');

    // 品項 3 + 1，圖例 1 + 3；不辣不畫
    expect(chilies).toHaveLength(8);
    const nameOf = (text: string) => drawn.find((run) => run.text === text)!;
    const mediumName = nameOf('炒麵 1');
    const pageHeight = 841.89;
    const itemChilies = chilies.filter(
      ({ y }) => pageHeight - y < mediumName.bottom + 1,
    );
    expect(itemChilies.slice(0, 3).every(({ x }) => x > mediumName.right)).toBe(
      true,
    );

    const legend = nameOf('辣椒圖示為固定辣度，不能調整：');
    const currency = drawn.find((run) => run.text.startsWith('價格以'))!;
    expect(legend.bottom).toBeLessThanOrEqual(currency.y);
    const legendRow = drawn
      .filter((run) => run.y === legend.y)
      .sort((a, b) => a.x - b.x)
      .map(({ text }) => text);
    expect(legendRow).toEqual([
      '辣椒圖示為固定辣度，不能調整：',
      '微辣',
      '中辣',
    ]);
    const lastItemLine = Math.max(
      ...drawn
        .filter((run) => run.y < legend.y && run !== legend)
        .map(({ bottom }) => bottom),
    );
    expect(lastItemLine).toBeLessThanOrEqual(legend.y);
  });

  it('draws no chilies or legend when no item has a fixed spice level', async () => {
    publicMenusService.findOrderMenu.mockResolvedValue(
      menuOf([{ name: '炒麵', items: 2 }]),
    );
    const chilies = recordChilies();
    const translate = vi.spyOn(service['i18n'], 't');

    await service.orderMenu('org-1', 'zh-TW');

    expect(chilies).toEqual([]);
    expect(
      translate.mock.calls.filter(([key]) => key.includes('spice')),
    ).toEqual([]);
  });

  it.each(languagesEnum.enumValues)(
    'has glyphs in both weights of its font for every %s label',
    (lang) => {
      const valuesOf = (node: unknown): string[] =>
        typeof node === 'string'
          ? [node]
          : Object.values(node as Record<string, unknown>).flatMap(valuesOf);
      const labels = valuesOf(
        (translationsOf(lang).menus as { pdf: unknown }).pdf,
      );
      const text = [
        ...labels,
        new Intl.DisplayNames([lang], { type: 'currency' }).of('TWD'),
        new Intl.NumberFormat(lang, { signDisplay: 'exceptZero' }).format(
          1234567890,
        ),
        '\u00a0',
      ].join('');

      for (const font of fontsOf(MENU_PDF_FONT_FAMILIES[lang]))
        expect(
          Array.from(text).filter(
            (char) => !font.hasGlyphForCodePoint(char.codePointAt(0) ?? 0),
          ),
        ).toEqual([]);
    },
  );
});

const ZH_TW_DINING_RULES = [
  '#遠距辦公 #Wi-Fi #插座 #個人不限時 #寵物友善 #親子友善',
  '',
  '【點餐取餐】',
  '・內用、現場外帶與貓速通請掃描店內 QR code 點餐，沒有手機可使用櫃檯的平板',
  '・線上自取：線上點餐，到店直接取餐',
  '・請依取餐看板號碼取餐',
  '',
  '【內用規定】',
  '・客滿時請於門市入口掃描 QR code 取號候位',
  '・每人低消任一餐點，禁帶外食',
  '・個人用餐不限時；2 人以上為團體，客滿時限用餐 2 小時',
  '・用餐後請將餐具放到自助回收區',
  '',
  '【友善空間】',
  '・歡迎遠距辦公，也可當作共享辦公空間',
  '・提供 Wi-Fi，密碼印在內用點餐 QR code 旁',
  '・每個座位都有插座',
  '・歡迎攜帶寵物，請全程牽繩，寵物不上座椅與桌面',
  '・寵物便溺請飼主自行清理',
  '・提供寵物水碗，菜單也有狗狗、貓咪餐點',
  '・店內有兩隻家貓，偶爾會出來走動，不一定在店內',
  '・提供兒童座椅',
  '',
  '【店內規範】',
  '・室內全面禁菸',
].join('\n');
const EN_DINING_RULES = [
  '#RemoteWork #Wi-Fi #PowerOutlets #SoloNoTimeLimit #PetFriendly #FamilyFriendly',
  '',
  '【Ordering & Pickup】',
  "・For Dine-in, In-store takeout and Meow-thru, scan the in-store QR code to order, or use the tablet at the counter if you don't have a phone",
  '・Online pickup: order online, then pick up in store',
  '・Collect your order when your number appears on the pickup board',
  '',
  '【Dining In】',
  "・When we're full, scan the QR code at the entrance to join the waitlist",
  '・Please order at least one item per person; no outside food',
  "・Solo diners have no time limit; parties of 2 or more may stay up to 2 hours when we're full",
  '・After your meal, please return your dishes to the self-service return area',
  '',
  '【Friendly Space】',
  '・Remote work is welcome — use us as a coworking space',
  '・Wi-Fi is available; the password is printed next to the dine-in ordering QR code',
  '・Every seat has a power outlet',
  '・Pets are welcome; please keep them on a leash at all times and off seats and tables',
  '・Please clean up after your pet',
  '・Water bowls are available, and our menu includes dog and cat meals',
  '・Two house cats live here and come out now and then; they may not be around',
  '・High chairs are available',
  '',
  '【House Rules】',
  '・No smoking indoors',
].join('\n');

describe('MenuPdfService.diningRules', () => {
  const menuFindFirst = vi.fn();
  const diningRulesFindFirst = vi.fn();
  const organizationFindFirst = vi.fn();
  const service = new MenuPdfService(
    {
      query: {
        diningRules: { findFirst: diningRulesFindFirst },
        organizationWifi: { findFirst: vi.fn() },
        menu: { findFirst: menuFindFirst },
        organization: { findFirst: organizationFindFirst },
      },
    } as unknown as DrizzleDB,
    i18n,
    { findOrderMenu: vi.fn() } as unknown as PublicMenusService,
  );

  beforeEach(() => {
    diningRulesFindFirst.mockResolvedValue(undefined);
    organizationFindFirst.mockResolvedValue({ name: '碧露 大園店' });
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it.each([
    ['zh-TW', '用餐須知', ZH_TW_DINING_RULES],
    ['en', 'Dining Guidelines', EN_DINING_RULES],
  ] as const)(
    'draws the %s menu name and description on one A4 page',
    async (lang, name, description) => {
      menuFindFirst.mockResolvedValue({
        name: { [lang]: name },
        description: { [lang]: description },
      });
      const { drawn } = recordText();

      const pdf = await service.diningRules('org-1', lang);
      const raw = pdf.toString('latin1');
      const text = drawn.map((run) => run.text).join('');

      expect(raw).toMatch(/\/Type \/Pages\n\/Count 1\n/);
      expect(raw).toContain('/MediaBox [0 0 595.28 841.89]');
      expect(contentOf(pdf)).not.toContain('DeviceRGB');
      for (const line of [name, ...description.split('\n')])
        expect(text.replace(/\s/g, '')).toContain(
          line.replace(/\s/g, '').slice(0, 6),
        );
      expect(Math.max(...drawn.map(({ bottom }) => bottom))).toBeLessThan(
        841.89 - mm(16),
      );
    },
  );

  it('falls back to the default language when the requested one is missing', async () => {
    menuFindFirst.mockResolvedValue({
      name: { 'zh-TW': '用餐須知' },
      description: { 'zh-TW': '・室內全面禁菸' },
    });
    const { drawn } = recordText();

    await service.diningRules('org-1', 'ja');

    expect(drawn.map(({ text }) => text).join('')).toContain('室內全面禁菸');
  });

  it('draws the brand rules when the store has none of its own', async () => {
    menuFindFirst.mockResolvedValue({
      name: { 'zh-TW': '大園店' },
      description: null,
    });
    diningRulesFindFirst.mockResolvedValue({
      name: { 'zh-TW': '用餐須知' },
      description: { 'zh-TW': '・室內全面禁菸' },
    });
    const { drawn } = recordText();

    await service.diningRules('org-1', 'zh-TW');

    const text = drawn.map((run) => run.text).join('');
    expect(text).toContain('用餐須知');
    expect(text).toContain('室內全面禁菸');
  });

  it('rejects when neither the store nor the brand has rules', async () => {
    menuFindFirst.mockResolvedValue({
      name: { 'zh-TW': '用餐須知' },
      description: { 'zh-TW': '  ' },
    });

    const error = await service
      .diningRules('org-1', 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      400,
      expect.objectContaining({ code: 'diningRulesMissing' }),
    ]);
  });

  it('rejects a store without a menu', async () => {
    menuFindFirst.mockResolvedValue(undefined);

    const error = await service
      .diningRules('org-1', 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      404,
      expect.objectContaining({ code: 'menuNotFound' }),
    ]);
  });

  it('shrinks the text to fit the rules of the store on the same page', async () => {
    const extra = Array.from(
      { length: 5 },
      (_, index) => `・Rule ${index + 1} of this store`,
    );
    menuFindFirst.mockResolvedValue({
      name: { en: 'Dining Guidelines' },
      description: null,
      extraDiningRules: { en: extra.join('\n') },
    });
    diningRulesFindFirst.mockResolvedValue({
      name: { en: 'Dining Guidelines' },
      description: { en: `${EN_DINING_RULES}\n・One more rule` },
    });
    const { drawn } = recordText();

    await service.diningRules('org-1', 'en');

    expect(drawn.every(({ page }) => page === 0)).toBe(true);
    const text = drawn.map((run) => run.text).join('');
    expect(text).toContain('At This Store');
    expect(text).toContain('Rule 5 of this store');
  });

  it('rejects rules that do not fit on one page instead of cutting them off', async () => {
    menuFindFirst.mockResolvedValue({
      name: { 'zh-TW': '用餐須知' },
      description: {
        'zh-TW': Array.from(
          { length: 60 },
          (_, index) => `・第 ${index + 1} 條規定`,
        ).join('\n'),
      },
    });

    const error = await service
      .diningRules('org-1', 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      400,
      expect.objectContaining({ code: 'diningRulesPdfTooLong' }),
    ]);
  });
});
