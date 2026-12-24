import type { ConfigService } from '@nestjs/config';

// Resend 等寄信服務的 SMTP 帳號不是 email，寄件信箱要另外用 MAIL_FROM 設定
// https://resend.com/docs/send-with-smtp
export const mailSender = (config: ConfigService): string | undefined =>
  config.get<string>('MAIL_FROM') || config.get<string>('MAIL_USER');
