import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import type { HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { create as createFont, type Font } from 'fontkit';
import { I18nContext, type I18nService } from 'nestjs-i18n';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

import { languagesEnum } from '../db/schema/enums.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { MENU_PDF_FONT_FAMILIES } from '../menus/menu-pdf-layout.js';
import { waitlistQrToken } from '../waitlist/waitlist-qr-token.js';

import { dineInTableToken, orderModeToken } from './order-qr-token.js';
import { QrCardPdfService } from './qr-card-pdf.service.js';
import { QrCardsService } from './qr-cards.service.js';

const translationsOf = (lang: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../i18n/${lang}/common.json`, import.meta.url),
      'utf8',
    ),
  ) as Record<string, Record<string, unknown>>;

const i18n = {
  t: (key: string, { lang, args }: { lang: string; args?: object }) =>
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
} as unknown as I18nService<I18nTranslations>;

const NEXT_URL = 'https://biru.test';
const configService = {
  getOrThrow: () => NEXT_URL,
} as unknown as ConfigService;

const storeOf = (overrides: object = {}) => ({
  driveThruEnabled: true,
  id: 'org-1',
  name: '碧露 信義店',
  secret: 'qr-secret',
  slug: 'xinyi',
  ssid: null,
  password: null,
  ...overrides,
});

const tablesOf = (tableNumbers: number[]) =>
  tableNumbers.map((tableNumber) => ({ tableNumber }));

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

describe('QrCardPdfService', () => {
  const where = vi.fn();
  const join = { innerJoin: () => join, leftJoin: () => join, where };
  const findTables = vi.fn();
  const db = {
    query: { diningTable: { findMany: findTables } },
    select: () => ({ from: () => join }),
  } as unknown as DrizzleDB;
  const service = new QrCardPdfService(
    new QrCardsService(db, i18n, configService),
  );

  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    where.mockResolvedValue([storeOf()]);
    findTables.mockResolvedValue(tablesOf([1, 2, 3]));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('draws one A6 PDF/X-1a page per dine-in table with its signed QR code', async () => {
    const create = vi.spyOn(QRCode, 'create');

    const pdf = await service.dineInTables('org-1', undefined, 'zh-TW');
    const raw = pdf.toString('latin1');

    expect(raw.startsWith('%PDF-1.4\n')).toBe(true);
    expect(raw).toMatch(/\/Type \/Pages\n\/Count 3\n/);
    expect(raw.match(/\/MediaBox \[0 0 297.64 419.53\]/g)).toHaveLength(3);
    expect(raw.match(/\/TrimBox \[0 0 297.64 419.53\]/g)).toHaveLength(3);
    expect(raw).toContain('/GTS_PDFXVersion');
    expect(raw).toContain('/OutputConditionIdentifier (FOGRA39)');
    expect(raw).toContain('+NotoSansTC-Bold');
    expect(raw).not.toContain('DeviceRGB');
    expect(create.mock.calls.map(([text]) => text)).toEqual(
      [1, 2, 3].map(
        (table) =>
          `${NEXT_URL}/order/dine-in/xinyi?${new URLSearchParams({
            tableNumber: String(table),
            tableToken: dineInTableToken('org-1', 'qr-secret', table),
          })}`,
      ),
    );
  });

  it('draws the QR code as vector CMYK squares, not an image', async () => {
    const pdf = await service.dineInTables('org-1', 1, 'en');
    const content = contentOf(pdf);

    expect(pdf.toString('latin1')).not.toContain('/Subtype /Image');
    expect(content).toContain('/DeviceCMYK cs\n0.8 0.57 0.5 0.55 scn');
    expect(content.match(/ re\n/g)?.length).toBeGreaterThan(100);
  });

  it('prints only the requested table', async () => {
    const create = vi.spyOn(QRCode, 'create');
    const drawn = recordText();

    const raw = (await service.dineInTables('org-1', 2, 'zh-TW')).toString(
      'latin1',
    );

    expect(raw).toMatch(/\/Type \/Pages\n\/Count 1\n/);
    expect(create.mock.calls[0][0]).toContain('tableNumber=2&');
    expect(drawn).toEqual(
      expect.arrayContaining(['碧露 信義店', '內用', '桌號 2']),
    );
  });

  it('says in Chinese under the ordering QR codes that they lead to the drink labels', async () => {
    const cards = new QrCardsService(db, i18n, configService);
    const store = await cards.storeOf('org-1');

    for (const lang of languagesEnum.enumValues) {
      for (const { instruction } of [
        cards.dineInTable(store, 1, lang),
        cards.orderMode(store, 'counter', lang),
        cards.orderMode(store, 'driveThru', lang),
      ]) {
        const lines = instruction.split('\n');
        expect(lines).toHaveLength(lang === 'zh-TW' ? 2 : 3);
        expect(lines.at(-1)).toBe('掃描此處可獲得標示資訊');
      }
      expect(cards.waitlist(store, lang).instruction).not.toContain('\n');
    }
  });

  it.each([
    ['a table the store does not have', 4, [1, 2, 3, 5]],
    ['a store without dine-in tables', undefined, []],
  ])('refuses %s', async (_, tableNumber, tableNumbers) => {
    findTables.mockResolvedValue(tablesOf(tableNumbers));

    const error: unknown = await service
      .dineInTables('org-1', tableNumber, 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      400,
      expect.objectContaining({ code: 'tableNumberOutOfRange' }),
    ]);
  });

  it('answers 404 for an unknown store', async () => {
    where.mockResolvedValue([]);

    const error: unknown = await service
      .waitlist('missing', 'zh-TW')
      .catch((caught: unknown) => caught);

    expect((error as HttpException).getStatus()).toBe(404);
  });

  it.each([
    [
      { ssid: 'Biru-Guest', password: 'latte1234' },
      ['Wi-Fi：Biru-Guest', '密碼：latte1234'],
    ],
    [{ ssid: 'Biru-Open', password: '' }, ['Wi-Fi：Biru-Open']],
    [{ ssid: '', password: 'latte1234' }, []],
    [{ ssid: null, password: null }, []],
  ])('prints the Wi-Fi %j under the QR code as %j', async (wifi, lines) => {
    where.mockResolvedValue([storeOf(wifi)]);
    const drawn = recordText();

    await service.dineInTables('org-1', 1, 'zh-TW');

    expect(drawn.filter((text) => /Wi-Fi|密碼/.test(text))).toEqual(lines);
  });

  it('leaves the Wi-Fi off the counter and drive-thru cards', async () => {
    where.mockResolvedValue([
      storeOf({ ssid: 'Biru-Guest', password: 'latte1234' }),
    ]);
    const drawn = recordText();

    await service.orderMode('org-1', 'counter', 'zh-TW');

    expect(drawn).toContain('現場外帶');
    expect(drawn.filter((text) => /Wi-Fi|密碼/.test(text))).toEqual([]);
  });

  it.each([
    ['counter', 'counter', 'In-store takeout'],
    ['driveThru', 'drive-thru', 'Meow-thru'],
  ] as const)(
    'signs the %s card with its order mode token',
    async (mode, path, label) => {
      const create = vi.spyOn(QRCode, 'create');
      const drawn = recordText();

      await service.orderMode('org-1', mode, 'en');

      expect(create.mock.calls[0][0]).toBe(
        `${NEXT_URL}/order/${path}/xinyi?${new URLSearchParams({
          modeToken: orderModeToken('org-1', 'qr-secret', mode),
        })}`,
      );
      expect(drawn).toContain(label);
    },
  );

  it('refuses the drive-thru card at a store without a drive-thru', async () => {
    where.mockResolvedValue([storeOf({ driveThruEnabled: false })]);

    await expect(
      service.orderMode('org-1', 'driveThru', 'zh-TW'),
    ).rejects.toMatchObject({ response: { code: 'driveThruUnavailable' } });
    await expect(
      service.orderMode('org-1', 'counter', 'zh-TW'),
    ).resolves.toBeInstanceOf(Buffer);
  });

  it('points the waitlist card at the waitlist QR scan with its token', async () => {
    const create = vi.spyOn(QRCode, 'create');
    const drawn = recordText();

    await service.waitlist('org-1', 'ja');

    expect(create.mock.calls[0][0]).toBe(
      `${NEXT_URL}/api/organizations/xinyi/waitlist/qr?${new URLSearchParams({
        token: waitlistQrToken('org-1', 'qr-secret'),
      })}`,
    );
    expect(drawn).toContain('順番待ち');
  });

  it('refuses text no font can draw and names only those characters', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string, { args }: { args: object }) =>
        `${key} ${JSON.stringify(args)}`,
    } as unknown as I18nContext);
    where.mockResolvedValue([
      storeOf({ ssid: 'Biru \u{1F600}', password: '' }),
    ]);

    const error: unknown = await service
      .dineInTables('org-1', 1, 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      400,
      expect.objectContaining({
        code: 'qrCardPdfUnsupportedCharacter',
        message: `common.orders.qrCardPdfUnsupportedCharacter ${JSON.stringify({ text: '\u{1F600}' })}`,
      }),
    ]);
  });

  it('refuses a card whose text leaves too little room for the QR code', async () => {
    where.mockResolvedValue([storeOf({ name: '碧露咖啡'.repeat(40) })]);

    const error: unknown = await service
      .orderMode('org-1', 'counter', 'zh-TW')
      .catch((caught: unknown) => caught);

    expect(responseOf(error)).toEqual([
      400,
      expect.objectContaining({ code: 'qrCardPdfTooLong' }),
    ]);
  });

  it('fits the longest Wi-Fi details on a dine-in card', async () => {
    where.mockResolvedValue([
      storeOf({ ssid: 'W'.repeat(32), password: 'W'.repeat(63) }),
    ]);

    await expect(
      service.dineInTables('org-1', 1, 'en'),
    ).resolves.toBeInstanceOf(Buffer);
  });

  it.each(languagesEnum.enumValues)(
    'has glyphs in both weights of its font for every %s label',
    (lang) => {
      const { orderModes, qrCards } = translationsOf(lang);
      const text = [
        ...Object.values(orderModes as Record<string, string>),
        ...Object.values(qrCards as Record<string, string>),
      ].join('');

      for (const weight of ['Regular', 'Bold']) {
        const font = createFont(
          readFileSync(
            `assets/fonts/${MENU_PDF_FONT_FAMILIES[lang]}-${weight}.ttf`,
          ),
        ) as Font;
        expect(
          Array.from(text).filter(
            (char) => !font.hasGlyphForCodePoint(char.codePointAt(0) ?? 0),
          ),
        ).toEqual([]);
      }
    },
  );
});
