import { createHash, randomBytes, randomInt } from 'node:crypto';

import type { Response } from 'express';

import { setSiteCookie, siteCookieName } from '../common/utils/cookies.js';
import { isSameToken, sign } from '../orders/order-qr-token.js';

export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_TTL_MS = 10 * 60 * 1000;
// https://www.rfc-editor.org/rfc/rfc8628#section-3.2
export const PAIRING_POLL_INTERVAL_SECONDS = 5;
export const APPROVED_PAIRING_MIN_TTL_MS = 60 * 1000;

// https://datatracker.ietf.org/doc/draft-ietf-httpbis-rfc6265bis/
// 瀏覽器把 cookie 的有效期截短在 400 天
const CREDENTIAL_TTL_MS = 400 * 24 * 60 * 60 * 1000;

export const TABLET_DEVICE_COOKIE = siteCookieName('tablet_device');

const SOCKET_TOKEN_PURPOSE = 'biru-tablet-socket-v1';

export const pairingCode = () =>
  Array.from(
    { length: PAIRING_CODE_LENGTH },
    () => PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)],
  ).join('');

export const normalizePairingCode = (code: string) =>
  code.replace(/[\s-]/g, '').toUpperCase();

export const randomSecret = () => randomBytes(32).toString('base64url');

export const hashSecret = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export const setTabletDeviceCookie = (res: Response, credential: string) =>
  setSiteCookie(
    res,
    TABLET_DEVICE_COOKIE,
    credential,
    new Date(Date.now() + CREDENTIAL_TTL_MS),
  );

export const tabletSocketToken = (tabletId: string) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required');
  return sign(SOCKET_TOKEN_PURPOSE, secret, tabletId);
};

export const isValidTabletSocketToken = (tabletId: string, token: string) =>
  isSameToken(tabletSocketToken(tabletId), token);
