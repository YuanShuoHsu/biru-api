import { MAILER_OPTIONS, type MailerOptions } from '@nestjs-modules/mailer';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { I18nModule } from 'nestjs-i18n';
import { join } from 'node:path';

import { AdminGuard } from '../common/guards/admin.guard.js';

import { MailsModule } from './mails.module.js';
import { MailsService } from './mails.service.js';

describe('MailsModule', () => {
  it('寄信不用 Render 免費方案擋掉的連接埠', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          isGlobal: true,
          load: [
            () => ({
              MAIL_HOST: 'smtp.example.invalid',
              MAIL_PASS: 'mail-password',
              MAIL_PREVIEW: 'false',
              MAIL_USER: 'mailer@example.com',
            }),
          ],
        }),
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
        MailsModule,
      ],
    })
      .overrideGuard(AdminGuard)
      .useValue({})
      .overrideProvider(MailsService)
      .useValue({})
      .compile();

    expect(
      moduleRef.get<MailerOptions>(MAILER_OPTIONS).transport,
    ).toMatchObject({ port: 2587, secure: false });
  });
});
