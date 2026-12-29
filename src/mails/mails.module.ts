import { MailerModule } from '@nestjs-modules/mailer';
import { HandlebarsAdapter } from '@nestjs-modules/mailer/adapters/handlebars.adapter';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import Handlebars from 'handlebars';
import { I18nService } from 'nestjs-i18n';
import { join } from 'node:path';
import { PRODUCT_NAME } from '../common/constants/product.js';
import { maskStringArgs } from '../common/utils/i18n-literal-args.js';
import { mailSender } from '../common/utils/mail-sender.js';

import { EmailSubscriptionsController } from './email-subscriptions.controller.js';
import { MailsController } from './mails.controller.js';
import { MailsService } from './mails.service.js';

@Module({
  imports: [
    MailerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService, I18nService],
      useFactory: (config: ConfigService, i18n: I18nService) => {
        const isPreview = config.get('MAIL_PREVIEW') === 'true';

        return {
          transport: isPreview
            ? {
                jsonTransport: true,
              }
            : {
                host: config.get('MAIL_HOST'),
                // Render 免費方案擋對外的 25、465、587
                // https://resend.com/docs/send-with-smtp
                port: 2587,
                secure: false,
                // https://nodemailer.com/smtp
                connectionTimeout: 10_000,
                socketTimeout: 60_000,
                auth: {
                  user: config.get('MAIL_USER'),
                  pass: config.get('MAIL_PASS'),
                },
              },
          defaults: {
            from: `"${PRODUCT_NAME}" <${mailSender(config)}>`,
          },
          preview: isPreview,
          template: {
            dir: join(process.cwd(), 'views', 'mail'),
            adapter: new HandlebarsAdapter({
              t: (key: string, args: object, options?: object) => {
                if (!options) return i18n.hbsHelper(key, args, options);
                const masked = maskStringArgs(args);
                return masked.restore(
                  i18n.hbsHelper(key, masked.args, options),
                );
              },
              tHtml: (key: string, args: object, options: object) => {
                const masked = maskStringArgs(
                  Object.fromEntries(
                    Object.entries(args).map(([name, value]) => [
                      name,
                      typeof value === 'string'
                        ? Handlebars.Utils.escapeExpression(value)
                        : value,
                    ]),
                  ),
                );
                return masked.restore(
                  i18n.hbsHelper(key, masked.args, options),
                );
              },
            }),
            options: {
              strict: true,
            },
          },
          options: {
            partials: {
              dir: join(process.cwd(), 'views', 'mail', 'styles'),
              options: {
                strict: true,
              },
            },
          },
        };
      },
    }),
  ],
  controllers: [EmailSubscriptionsController, MailsController],
  providers: [MailsService],
  exports: [MailsService],
})
export class MailsModule {}
