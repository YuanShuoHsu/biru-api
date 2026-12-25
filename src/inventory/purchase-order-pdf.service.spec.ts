import { readFileSync } from 'node:fs';

import type { HttpException } from '@nestjs/common';
import type { I18nService } from 'nestjs-i18n';
import PDFDocument from 'pdfkit';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import type { PurchaseOrderResponseDto } from './dto/purchase-order.dto.js';
import { PurchaseOrderPdfService } from './purchase-order-pdf.service.js';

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

const item = (overrides: object = {}) => ({
  id: 'item-milk',
  ingredientId: 'milk',
  ingredientName: { 'zh-TW': '牛奶', en: 'Milk' },
  unitCode: 'MLT' as const,
  ingredientSupplierId: 'farm',
  ingredientPrice: '200.00',
  ingredientPackageQuantity: '2.000',
  ingredientPackageUnitCode: 'LTR' as const,
  packageQuantity: '2.000',
  packageUnitCode: 'LTR' as const,
  quantity: '3.000',
  unitPrice: '200.00',
  receivedQuantity: '0.000',
  ...overrides,
});

const orderOf = (overrides: object = {}): PurchaseOrderResponseDto => ({
  id: 'po-1',
  organizationId: 'org-1',
  supplierId: 'farm',
  supplierName: '牧場',
  status: 'submitted',
  source: 'auto',
  note: '週五前送達',
  submittedAt: new Date('2026-12-10T01:30:00Z'),
  priceCurrency: 'TWD',
  totalPrice: '650.00',
  createdBy: null,
  createdByName: null,
  createdByEmail: null,
  items: [
    item(),
    item({
      id: 'item-cream',
      ingredientId: 'cream',
      ingredientName: { 'zh-TW': '鮮奶油' },
      packageQuantity: '1.000',
      quantity: '1.500',
      unitPrice: '166.67',
    }),
  ],
  unorderedItems: [],
  createdAt: new Date('2026-12-09T01:00:00Z'),
  updatedAt: new Date('2026-12-10T01:30:00Z'),
  ...overrides,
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

describe('PurchaseOrderPdfService', () => {
  const service = new PurchaseOrderPdfService(i18n);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('draws an A4 PDF/X-1a with the store, supplier, items, subtotals and total', async () => {
    const drawn = recordText();

    const pdf = await service.render('碧露 信義店', orderOf(), 'zh-TW');
    const raw = pdf.toString('latin1');

    expect(raw.startsWith('%PDF-1.4\n')).toBe(true);
    expect(raw).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(raw).toContain('/GTS_PDFXVersion');
    expect(pageCount(pdf)).toBe(1);
    expect(drawn).toEqual(
      expect.arrayContaining([
        '碧露 信義店',
        '採購單',
        '供應商：牧場',
        '採購單編號：po-1',
        '送出時間：2026年12月10日 上午9:30',
        '牛奶',
        '2 L',
        '3',
        '$200',
        '$600',
        '鮮奶油',
        '1.5',
        '$166.67',
        '$250.01',
        '合計：$650',
        '備註：週五前送達',
      ]),
    );
  });

  it('marks drafts and cancelled orders, and leaves unpriced amounts blank', async () => {
    const drawn = recordText();

    await service.render(
      'Biru',
      orderOf({
        items: [item({ unitPrice: null })],
        note: null,
        status: 'cancelled',
        submittedAt: null,
        supplierName: null,
        totalPrice: null,
      }),
      'en',
    );

    expect(drawn).toEqual(
      expect.arrayContaining([
        'Purchase order (cancelled)',
        'Supplier: —',
        'Submitted: Draft',
        'Milk',
        'Total: —',
      ]),
    );
    expect(drawn.filter((text) => text === '—')).toHaveLength(2);
    expect(drawn.some((text) => text.startsWith('Note:'))).toBe(false);
  });

  it('continues long orders on new pages', async () => {
    const pdf = await service.render(
      'Biru',
      orderOf({
        items: Array.from({ length: 80 }, (_, index) =>
          item({ id: `item-${index}`, ingredientId: `ingredient-${index}` }),
        ),
      }),
      'zh-TW',
    );

    expect(pageCount(pdf)).toBeGreaterThan(1);
  });

  it('refuses characters no bundled font can print', async () => {
    const error: unknown = await service
      .render('Biru', orderOf({ note: '\u{1FAE0}' }), 'zh-TW')
      .catch((caught: unknown) => caught);

    expect((error as HttpException).getStatus()).toBe(400);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'purchaseOrderPdfUnsupportedCharacter',
    });
  });
});
