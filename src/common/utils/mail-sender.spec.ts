import { ConfigService } from '@nestjs/config';

import { mailSender } from './mail-sender.js';

describe('mailSender', () => {
  it('uses MAIL_FROM when the SMTP user is not an email address', () => {
    expect(
      mailSender(
        new ConfigService({
          MAIL_FROM: 'contact@example.com',
          MAIL_USER: 'resend',
        }),
      ),
    ).toBe('contact@example.com');
  });

  it.each([undefined, ''])('falls back to MAIL_USER when it is %j', (from) => {
    expect(
      mailSender(
        new ConfigService({ MAIL_FROM: from, MAIL_USER: 'mailer@example.com' }),
      ),
    ).toBe('mailer@example.com');
  });
});
