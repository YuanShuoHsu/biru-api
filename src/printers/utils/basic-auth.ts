import { digestHa1, safeEqual } from './digest-auth.js';

// https://datatracker.ietf.org/doc/html/rfc7617
export const BASIC_CHALLENGE = 'Basic realm="biru-label-printer"';

export const parseBasicAuthorization = (
  header: string | undefined,
): { password: string; username: string } | null => {
  const encoded = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header ?? '')?.[1];
  if (!encoded) return null;

  const credentials = Buffer.from(encoded, 'base64').toString('utf8');
  const separator = credentials.indexOf(':');
  if (separator < 0) return null;

  return {
    password: credentials.slice(separator + 1),
    username: credentials.slice(0, separator),
  };
};

export const verifyPassword = (
  { password, username }: { password: string; username: string },
  ha1: string,
) => safeEqual(digestHa1(username, password), ha1);
