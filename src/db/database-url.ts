const SUPABASE_HOST = /\.supabase\.com?$/i;

// https://supabase.com/docs/guides/platform/ssl-enforcement#a-note-about-postgres-ssl-modes
const SUPABASE_TLS =
  'sslmode=verify-full&sslrootcert=certs/supabase-prod-ca-2021.crt';

export const databaseUrl = (url = process.env.DATABASE_URL) => {
  if (!url || !SUPABASE_HOST.test(URL.parse(url)?.hostname ?? '')) return url;

  // 重複的參數以最後一個為準，所以接在最後就能蓋過連線字串原有的 sslmode
  // https://github.com/brianc/node-postgres/tree/master/packages/pg-connection-string#tcp-connections
  return `${url}${url.includes('?') ? '&' : '?'}${SUPABASE_TLS}`;
};
