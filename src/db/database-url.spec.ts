import { readFileSync } from 'node:fs';

import { Client } from 'pg';

import { databaseUrl } from './database-url.js';

const POOLER =
  'postgresql://postgres.ref:p%40ss@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres';
const CA = readFileSync('certs/supabase-prod-ca-2021.crt', 'utf8');

const connect = (url: string) =>
  new Client({ connectionString: databaseUrl(url) });

describe('databaseUrl', () => {
  it.each([
    POOLER,
    'postgresql://postgres:p%40ss@db.ref.supabase.co:5432/postgres',
  ])('連到 Supabase 時加密，並以 Supabase 根憑證驗證：%s', (url) => {
    const client = connect(url);

    expect(client.ssl).toEqual({ ca: CA });
    expect(client.password).toBe('p@ss');
    expect(client.database).toBe('postgres');
  });

  it.each(['sslmode=disable', 'sslmode=no-verify', 'ssl=false'])(
    '連線字串原有的 %s 不能關掉加密或驗證',
    (params) => {
      expect(connect(`${POOLER}?${params}`).ssl).toEqual({ ca: CA });
    },
  );

  it('保留連線字串原有的其他參數', () => {
    expect(databaseUrl(`${POOLER}?application_name=biru`)).toContain(
      '?application_name=biru&sslmode=verify-full',
    );
  });

  it.each([
    'postgres://user:secret@localhost:5432/biru',
    'postgresql://postgres:restore@127.0.0.1:55432/postgres',
    'postgres://user:secret@supabase.com.example.com:5432/biru',
  ])('不是 Supabase 的資料庫維持原樣：%s', (url) => {
    expect(databaseUrl(url)).toBe(url);
  });
});
