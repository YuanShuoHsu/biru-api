import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { I18nModule } from 'nestjs-i18n';
import { join } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types.js';

import { LanguageResolver } from '../common/resolvers/language.resolver.js';

import { MenuPdfService } from './menu-pdf.service.js';
import { MenusController } from './menus.controller.js';
import { MenusService } from './menus.service.js';

describe('MenusController pdf downloads', () => {
  let app: INestApplication<App>;
  const orderMenu = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.3'));
  const diningRules = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4'));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
          resolvers: [LanguageResolver],
        }),
      ],
      controllers: [MenusController],
      providers: [
        { provide: MenuPdfService, useValue: { diningRules, orderMenu } },
      ],
    })
      .useMocker(() => ({}))
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('answers the store menu as an inline pdf in the requested language', async () => {
    const response = await request(app.getHttpServer())
      .get('/organizations/org-1/order-menu/pdf?lang=ja')
      .expect(200)
      .expect('content-type', 'application/pdf')
      .expect('content-disposition', 'inline; filename="menu.pdf"');

    expect(orderMenu).toHaveBeenCalledWith('org-1', 'ja');
    expect(Buffer.from(response.body as Buffer).toString()).toBe('%PDF-1.3');
  });

  it('answers the dining rules notice as an inline pdf in the requested language', async () => {
    const response = await request(app.getHttpServer())
      .get('/organizations/org-1/dining-rules/pdf?lang=en')
      .expect(200)
      .expect('content-type', 'application/pdf')
      .expect('content-disposition', 'inline; filename="dining-rules.pdf"');

    expect(diningRules).toHaveBeenCalledWith('org-1', 'en');
    expect(Buffer.from(response.body as Buffer).toString()).toBe('%PDF-1.4');
  });
});

describe('MenusController 上架品項的更新', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
          resolvers: [LanguageResolver],
        }),
      ],
      controllers: [MenusController],
      providers: [{ provide: MenusService, useValue: {} }],
    })
      .useMocker(() => ({}))
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        forbidNonWhitelisted: true,
        transform: true,
        whitelist: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    { name: { 'zh-TW': '拿鐵' } },
    { sweetness: 'Adjustable' },
    { offer: { price: '100', availability: 'SoldOut' } },
  ])('上架品項拒絕內容欄位 %j', async (body) => {
    await request(app.getHttpServer())
      .patch('/menu-items/item-1')
      .send(body)
      .expect(400);
  });
});
