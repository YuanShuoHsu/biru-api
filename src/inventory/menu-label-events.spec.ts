import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import request from 'supertest';
import type { App } from 'supertest/types.js';

import type { AuthRequest } from '../menus/guards/roles.guard.js';

import { IngredientsController } from './ingredients.controller.js';
import { InventoryImportsController } from './inventory-imports.controller.js';
import { MenuStockService } from './menu-stock.service.js';
import { OrganizationInventoryController } from './organization-inventory.controller.js';
import { RecipesController } from './recipes.controller.js';

const ORG = 'org';

describe('食譜與食材標示異動時推播菜單', () => {
  let app: INestApplication<App>;
  const refresh = vi.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        IngredientsController,
        InventoryImportsController,
        OrganizationInventoryController,
        RecipesController,
      ],
      providers: [{ provide: MenuStockService, useValue: { refresh } }],
    })
      .useMocker(
        () =>
          new Proxy(
            {},
            {
              get: (_, key) =>
                key === 'then' ? undefined : () => Promise.resolve({}),
            },
          ),
      )
      .compile();

    app = moduleRef.createNestApplication();
    app.use((req: AuthRequest, _res: unknown, next: () => void) => {
      req.organizationId = ORG;
      Object.assign(req, { session: { user: { id: 'owner' } } });
      next();
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    refresh.mockReset().mockResolvedValue(undefined);
  });

  it.each([
    ['patch', '/recipes/latte'],
    ['delete', '/recipes/latte'],
    ['post', '/recipes/latte/recipe-ingredients'],
    ['patch', '/recipes/latte/recipe-ingredients/milk'],
    ['delete', '/recipes/latte/recipe-ingredients/milk'],
    ['post', '/organizations/biru/recipes'],
    ['patch', '/ingredients/milk'],
  ] as const)('%s %s 讓開著的點餐頁重抓菜單', async (method, path) => {
    const { status } = await request(app.getHttpServer())
      [method](path)
      .send({});

    expect(status).toBeLessThan(300);
    expect(refresh).toHaveBeenCalledWith(ORG, true);
  });

  it.each(['ingredients', 'recipes'])('匯入 %s 也會推播', async (kind) => {
    await request(app.getHttpServer())
      .post(`/organizations/biru/imports/${kind}`)
      .attach('file', Buffer.from('name\n'), 'import.csv')
      .expect(200);

    expect(refresh).toHaveBeenCalledWith(ORG, true);
  });

  it.each([
    '/ingredients/milk/waste',
    '/organizations/biru/inventory/receipts',
  ])('%s 只改庫存，售完狀態沒變就不推播', async (path) => {
    await request(app.getHttpServer()).post(path).send({}).expect(201);

    expect(refresh.mock.calls).toEqual([[ORG]]);
  });
});
