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

describe('MenusController 改在品牌目錄編輯的舊內容端點', () => {
  let app: INestApplication<App>;
  const updateMenuSection = vi
    .fn()
    .mockResolvedValue({ id: 'section-1', image: null });
  // 停用的端點若還呼叫服務，就會因為方法不存在而回 500
  const menusService = { updateMenuSection };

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
      providers: [{ provide: MenusService, useValue: menusService }],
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
    ['post', '/menus/menu-1/menu-sections'],
    ['patch', '/menus/menu-1/menu-sections/reorder'],
    ['delete', '/menus/menu-1/menu-sections'],
    ['delete', '/menu-sections/section-1'],
    ['post', '/menu-sections/section-1/menu-items'],
    ['patch', '/menu-sections/section-1/menu-items/reorder'],
    ['delete', '/menu-sections/section-1/menu-items'],
    ['post', '/menu-items/item-1/offers'],
    ['delete', '/offers/offer-1'],
    ['post', '/menu-items/item-1/add-ons'],
    ['patch', '/menu-items/item-1/add-ons/reorder'],
    ['patch', '/menu-items/item-1/add-ons/add-on-1'],
    ['delete', '/menu-items/item-1/add-ons'],
    ['delete', '/menu-items/item-1/add-ons/add-on-1'],
    ['post', '/menus/menu-1/modifier-groups'],
    ['patch', '/menus/menu-1/modifier-groups/reorder'],
    ['patch', '/modifier-groups/group-1'],
    ['delete', '/menus/menu-1/modifier-groups'],
    ['delete', '/modifier-groups/group-1'],
    ['post', '/modifier-groups/group-1/modifiers'],
    ['patch', '/modifier-groups/group-1/modifiers/reorder'],
    ['patch', '/modifiers/modifier-1'],
    ['delete', '/modifier-groups/group-1/modifiers'],
    ['delete', '/modifiers/modifier-1'],
    ['post', '/menu-items/item-1/modifier-groups'],
    ['patch', '/menu-items/item-1/modifier-groups/reorder'],
    ['delete', '/menu-items/item-1/modifier-groups'],
    ['delete', '/menu-items/item-1/modifier-groups/link-1'],
  ] as const)('%s %s 回 410 menuMovedToCatalog', async (method, path) => {
    const response = await request(app.getHttpServer())
      [method](path)
      .send({ name: { 'zh-TW': '拿鐵' }, ids: ['a'] })
      .expect(410);

    expect(response.body).toMatchObject({
      code: 'menuMovedToCatalog',
      message: expect.stringContaining('品牌目錄') as string,
    });
  });

  it('分類只能改本店的出單設定', async () => {
    await request(app.getHttpServer())
      .patch('/menu-sections/section-1')
      .send({ name: { 'zh-TW': '飲品' } })
      .expect(400);
    expect(updateMenuSection).not.toHaveBeenCalled();

    await request(app.getHttpServer())
      .patch('/menu-sections/section-1')
      .send({ orderTicketPrinterId: 'printer-1' })
      .expect(200);
    expect(updateMenuSection).toHaveBeenCalledWith({
      where: { id: 'section-1' },
      data: { orderTicketPrinterId: 'printer-1' },
    });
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
