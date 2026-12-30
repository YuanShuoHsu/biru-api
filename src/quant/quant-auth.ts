// https://www.better-auth.com/docs/concepts/session-management#get-session
import { ServiceUnavailableException } from '@nestjs/common';

import type { Auth } from '../auth/index.js';

type Session = Auth['$Infer']['Session'];

// session 由 biru-api 驗證，這個行程不需要 BETTER_AUTH_SECRET，也不會有第二份登入規則
const getSession = async ({
  headers,
}: {
  headers: Headers;
}): Promise<Session | null> => {
  const cookie = headers.get('cookie');
  if (!cookie) return null;

  const response = await fetch(
    new URL('/api/auth/get-session', process.env.BETTER_AUTH_URL),
    { headers: { cookie } },
  ).catch((cause: unknown) => {
    throw new ServiceUnavailableException('biru-api is unreachable', { cause });
  });
  if (!response.ok)
    throw new ServiceUnavailableException(
      `biru-api get-session responded ${response.status}`,
    );

  return (await response.json()) as Session | null;
};

export const quantAuth = { api: { getSession }, options: {} };
