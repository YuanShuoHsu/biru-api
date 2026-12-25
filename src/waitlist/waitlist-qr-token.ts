import type { Response } from 'express';

import { setSiteCookie, siteCookieName } from '../common/utils/cookies.js';
import { isSameToken, sign } from '../orders/order-qr-token.js';

const WAITLIST_PURPOSE = 'biru-waitlist-v1';
const WAITLIST_QR_SESSION_PURPOSE = 'biru-waitlist-qr-session-v1';
const WAITLIST_QR_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export const WAITLIST_QR_SESSION_COOKIE = siteCookieName(
  'biru_waitlist_qr_session_v2',
);

type WaitlistQrSession = { expiresAt: Date; scannedAt: Date | null };

type IssuedWaitlistQrSession = {
  session: WaitlistQrSession;
  value: string;
};

export const waitlistQrToken = (organizationId: string, qrSecret: string) =>
  sign(WAITLIST_PURPOSE, qrSecret, organizationId);

export const isValidWaitlistQrToken = (
  organizationId: string,
  qrSecret: string,
  token: string,
) => isSameToken(waitlistQrToken(organizationId, qrSecret), token);

export const issueWaitlistQrSession = (
  organizationId: string,
  qrSecret: string,
  scannedAt: Date | null = new Date(),
): IssuedWaitlistQrSession => {
  const expiresAt = new Date(Date.now() + WAITLIST_QR_SESSION_TTL_MS);
  const payload = Buffer.from(
    JSON.stringify([
      organizationId,
      expiresAt.getTime(),
      scannedAt?.getTime() ?? null,
    ]),
  ).toString('base64url');

  return {
    session: { expiresAt, scannedAt },
    value: `${payload}.${sign(WAITLIST_QR_SESSION_PURPOSE, qrSecret, payload)}`,
  };
};

export const verifyWaitlistQrSession = (
  organizationId: string,
  qrSecret: string,
  value: unknown,
): WaitlistQrSession | null => {
  if (typeof value !== 'string') return null;

  const [payload, signature, ...rest] = value.split('.');
  if (
    !payload ||
    !signature ||
    rest.length ||
    !isSameToken(
      sign(WAITLIST_QR_SESSION_PURPOSE, qrSecret, payload),
      signature,
    )
  )
    return null;

  const [sessionOrganizationId, expiresAt, scannedAt] = JSON.parse(
    Buffer.from(payload, 'base64url').toString(),
  ) as [string, number, (number | null)?];

  if (sessionOrganizationId !== organizationId || !(expiresAt > Date.now()))
    return null;

  return {
    expiresAt: new Date(expiresAt),
    scannedAt: scannedAt ? new Date(scannedAt) : null,
  };
};

export const setWaitlistQrSessionCookie = (
  res: Response,
  { session, value }: IssuedWaitlistQrSession,
) => setSiteCookie(res, WAITLIST_QR_SESSION_COOKIE, value, session.expiresAt);
