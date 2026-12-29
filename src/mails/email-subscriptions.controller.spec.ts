import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import request from 'supertest';
import type { App } from 'supertest/types.js';

import { EmailSubscriptionsController } from './email-subscriptions.controller.js';
import { MailsService } from './mails.service.js';

describe('EmailSubscriptionsController', () => {
  let app: INestApplication<App>;
  const unsubscribe = vi.fn<MailsService['unsubscribe']>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EmailSubscriptionsController],
      providers: [
        {
          provide: MailsService,
          useValue: {
            unsubscribe,
            unsubscribePageUrl: (token: string) =>
              `http://localhost:3000/unsubscribe?token=${token}`,
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ forbidNonWhitelisted: true, whitelist: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    unsubscribe.mockReset().mockResolvedValue();
  });

  it('信箱的一鍵取消用表單 POST 就能取消', async () => {
    await request(app.getHttpServer())
      .post('/email-subscriptions/unsubscribe?token=abc')
      .type('form')
      .send('List-Unsubscribe=One-Click')
      .expect(204);

    expect(unsubscribe).toHaveBeenCalledWith('abc');
  });

  it('只開啟連結時轉到確認頁，不取消', async () => {
    await request(app.getHttpServer())
      .get('/email-subscriptions/unsubscribe?token=abc')
      .expect(302)
      .expect('Location', 'http://localhost:3000/unsubscribe?token=abc');

    expect(unsubscribe).not.toHaveBeenCalled();
  });
});
