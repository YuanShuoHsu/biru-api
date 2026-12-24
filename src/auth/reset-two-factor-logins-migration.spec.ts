import { rmSync } from 'node:fs';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { migrationsBefore } from '../../test/migrations-before.js';
import { createEmptyPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';

const MIGRATION = '0402_reset_two_factor_logins';

describe(`${MIGRATION}：兩步驟驗證要重新通過一次`, () => {
  let client: PGlite;
  let before: string;

  beforeAll(async () => {
    before = migrationsBefore(MIGRATION);
    client = createEmptyPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: before });

    await client.exec(`
      insert into "user" (id, name, first_name, email) values ('amy', 'Amy', 'Amy', 'amy@example.com');
      insert into session (id, token, user_id, login_method, expires_at, updated_at)
      select method, method, 'amy', method, now() + interval '7 days', now()
      from unnest(array['password', 'trustedDevice', 'twoFactor', 'passkey', 'social', 'emailVerification']) as method;
      insert into verification (id, identifier, value, expires_at) values
        ('trusted', 'trust-device-abc', 'amy', now() + interval '30 days'),
        ('challenge', '2fa-abc', 'amy', now() + interval '10 minutes');
    `);

    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  it('清掉通過兩步驟驗證的紀錄，通行金鑰與其他登入方式不變，也不登出任何人', async () => {
    const { rows } = await client.query<{ id: string; login_method: string }>(
      'select id, login_method from session order by id',
    );

    expect(
      Object.fromEntries(rows.map((row) => [row.id, row.login_method])),
    ).toEqual({
      emailVerification: 'emailVerification',
      passkey: 'passkey',
      password: 'password',
      social: 'social',
      trustedDevice: null,
      twoFactor: null,
    });
  });

  it('只刪信任裝置，不動其他驗證紀錄', async () => {
    const { rows } = await client.query('select id from verification');

    expect(rows).toEqual([{ id: 'challenge' }]);
  });
});
