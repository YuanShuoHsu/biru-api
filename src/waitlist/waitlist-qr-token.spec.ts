import {
  isValidWaitlistQrToken,
  issueWaitlistQrSession,
  verifyWaitlistQrSession,
  waitlistQrToken,
} from './waitlist-qr-token.js';

describe('waitlist QR token', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('accepts the token printed for the organization', () => {
    const token = waitlistQrToken('org', 'secret');
    expect(isValidWaitlistQrToken('org', 'secret', token)).toBe(true);
  });

  it.each([
    ['another organization', 'other', 'secret', (t: string) => t],
    ['a rotated secret', 'org', 'rotated', (t: string) => t],
    ['a tampered token', 'org', 'secret', (t: string) => `${t.slice(0, -1)}x`],
    ['an empty token', 'org', 'secret', () => ''],
  ])('rejects %s', (_, organizationId, qrSecret, tamper) => {
    const token = tamper(waitlistQrToken('org', 'secret'));
    expect(isValidWaitlistQrToken(organizationId, qrSecret, token)).toBe(false);
  });

  it('verifies an issued session until it expires', () => {
    vi.useFakeTimers({ now: new Date('2026-10-06T04:00:00Z') });
    const { session, value } = issueWaitlistQrSession('org', 'secret');

    expect(verifyWaitlistQrSession('org', 'secret', value)).toEqual(session);

    vi.setSystemTime(session.expiresAt);
    expect(verifyWaitlistQrSession('org', 'secret', value)).toBeNull();
  });

  it('accepts a session issued before the scan time was recorded', () => {
    const { value } = issueWaitlistQrSession('org', 'secret', null);

    expect(verifyWaitlistQrSession('org', 'secret', value)).toMatchObject({
      scannedAt: null,
    });
  });

  it.each([
    ['a missing cookie', undefined],
    ['a non-string cookie', { value: 'x' }],
    ['a malformed cookie', 'not-a-session'],
    ['an unsigned payload', `${Buffer.from('{').toString('base64url')}.sig`],
    ['extra segments', 'a.b.c'],
  ])('returns null for %s', (_, value) => {
    expect(verifyWaitlistQrSession('org', 'secret', value)).toBeNull();
  });
});
