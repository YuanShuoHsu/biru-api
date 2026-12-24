import { randomBytes } from 'node:crypto';

import { isSameToken, sign } from '../orders/order-qr-token.js';

const TOKEN_PURPOSE = 'biru-member-barcode-v1';

export const MEMBER_BARCODE_TTL_MS = 60 * 1000;
const CLOCK_SKEW_MS = 5 * 1000;

type MemberBarcode = { code: string; issuedAt: Date; nonce: string };

const signature = (payload: string) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required');
  return sign(TOKEN_PURPOSE, secret, payload);
};

export const newMemberCode = () => randomBytes(16).toString('base64url');

export const issueMemberBarcode = (code: string, issuedAt = new Date()) => {
  const nonce = randomBytes(16).toString('base64url');
  const payload = `${code}.${issuedAt.getTime()}.${nonce}`;

  return {
    expiresAt: new Date(issuedAt.getTime() + MEMBER_BARCODE_TTL_MS),
    issuedAt,
    nonce,
    token: `${payload}.${signature(payload)}`,
  };
};

export const readMemberBarcode = (token: string): MemberBarcode | null => {
  const separator = token.lastIndexOf('.');
  const payload = token.slice(0, Math.max(separator, 0));
  if (!isSameToken(signature(payload), token.slice(separator + 1))) return null;

  const [code, issuedAt, nonce] = payload.split('.');

  return { code, issuedAt: new Date(Number(issuedAt)), nonce };
};

export const isMemberBarcodeExpired = ({ issuedAt }: MemberBarcode) =>
  Date.now() > issuedAt.getTime() + MEMBER_BARCODE_TTL_MS + CLOCK_SKEW_MS;
