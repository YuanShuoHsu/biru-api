import type { PGlite } from '@electric-sql/pglite';

export const passTwoFactor = (client: PGlite) =>
  client.exec(`
    update "user" set two_factor_enabled = true
    where id in (select user_id from session);
    update session set login_method = 'twoFactor';
  `);
