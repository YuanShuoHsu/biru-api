import { isSameToken, sign } from '../orders/order-qr-token.js';

const UNSUBSCRIBE_PURPOSE = 'biru-email-unsubscribe-v1';

const signatureOf = (userId: string) => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required');

  return sign(UNSUBSCRIBE_PURPOSE, secret, userId);
};

export const unsubscribeToken = (userId: string): string =>
  `${Buffer.from(userId).toString('base64url')}.${signatureOf(userId)}`;

export const verifyUnsubscribeToken = (token: string): string | null => {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return null;

  const userId = Buffer.from(payload, 'base64url').toString();

  return isSameToken(signatureOf(userId), signature) ? userId : null;
};
