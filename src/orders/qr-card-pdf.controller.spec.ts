import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { NextFunction, Request, Response } from 'express';
import { I18nModule } from 'nestjs-i18n';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { LanguageResolver } from '../common/resolvers/language.resolver.js';
import { WaitlistController } from '../waitlist/waitlist.controller.js';

import { DineInTablesController } from './dine-in-tables.controller.js';
import { OrderModesController } from './order-modes.controller.js';
import { QrCardPdfService } from './qr-card-pdf.service.js';
import { QrCardPrintService } from './qr-card-print.service.js';

describe('QR card routes', () => {
  let app: INestApplication<App>;
  const pdf = Buffer.from('%PDF-1.4');
  const qrCardPdfService = {
    dineInTables: vi.fn().mockResolvedValue(pdf),
    orderMode: vi.fn().mockResolvedValue(pdf),
    waitlist: vi.fn().mockResolvedValue(pdf),
  };
  const qrCardPrintService = {
    enqueueDineInTables: vi.fn().mockResolvedValue(undefined),
    enqueueOrderMode: vi.fn().mockResolvedValue(undefined),
    enqueueWaitlist: vi.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
          resolvers: [LanguageResolver],
        }),
      ],
      controllers: [
        DineInTablesController,
        OrderModesController,
        WaitlistController,
      ],
      providers: [
        { provide: QrCardPdfService, useValue: qrCardPdfService },
        { provide: QrCardPrintService, useValue: qrCardPrintService },
      ],
    })
      .useMocker(() => ({}))
      .compile();

    app = moduleRef.createNestApplication();
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as Request & { organizationId: string }).organizationId = 'org-1';
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const expectPdf = async (url: string, filename: string) => {
    const response = await request(app.getHttpServer())
      .get(url)
      .expect(200)
      .expect('content-type', 'application/pdf')
      .expect('content-disposition', `inline; filename="${filename}"`);
    expect(Buffer.from(response.body as Buffer).toString()).toBe('%PDF-1.4');
  };

  it('answers the dine-in table cards in the requested language', async () => {
    await expectPdf(
      '/organizations/xinyi/dine-in-tables/pdf?lang=ja',
      'dine-in-tables.pdf',
    );

    expect(qrCardPdfService.dineInTables).toHaveBeenCalledWith(
      'org-1',
      undefined,
      'ja',
    );
  });

  it('passes table 0 on to be refused instead of printing every table', async () => {
    await expectPdf(
      '/organizations/xinyi/dine-in-tables/pdf?tableNumber=0',
      'dine-in-tables.pdf',
    );

    expect(qrCardPdfService.dineInTables).toHaveBeenCalledWith(
      'org-1',
      0,
      'zh-TW',
    );
  });

  it.each([
    ['counter', 'counter.pdf'],
    ['driveThru', 'drive-thru.pdf'],
  ])('answers the %s card as %s', async (mode, filename) => {
    await expectPdf(
      `/organizations/xinyi/order-modes/${mode}/pdf?lang=ko`,
      filename,
    );

    expect(qrCardPdfService.orderMode).toHaveBeenCalledWith(
      'org-1',
      mode,
      'ko',
    );
  });

  it('answers the waitlist card in the requested language', async () => {
    await expectPdf(
      '/organizations/xinyi/waitlist/qr-pdf?lang=en',
      'waitlist.pdf',
    );

    expect(qrCardPdfService.waitlist).toHaveBeenCalledWith('org-1', 'en');
  });

  it('prints the slips in the language of the admin page', async () => {
    const print = (path: string) =>
      request(app.getHttpServer())
        .post(`/organizations/xinyi/${path}`)
        .set('Accept-Language', 'ja')
        .expect(204);

    await print('dine-in-tables/print');
    await print('dine-in-tables/print?tableNumber=2');
    await print('order-modes/driveThru/print');
    await print('waitlist/qr-print');

    expect(qrCardPrintService.enqueueDineInTables.mock.calls).toEqual([
      ['org-1', undefined, 'ja'],
      ['org-1', 2, 'ja'],
    ]);
    expect(qrCardPrintService.enqueueOrderMode).toHaveBeenCalledWith(
      'org-1',
      'driveThru',
      'ja',
    );
    expect(qrCardPrintService.enqueueWaitlist).toHaveBeenCalledWith(
      'org-1',
      'ja',
    );
  });

  it('has no slip for online pickup, which customers order from home', async () => {
    await request(app.getHttpServer())
      .post('/organizations/xinyi/order-modes/pickup/print')
      .expect(400);
  });
});
