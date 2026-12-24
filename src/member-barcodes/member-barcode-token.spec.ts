import {
  isMemberBarcodeExpired,
  issueMemberBarcode,
  newMemberCode,
  readMemberBarcode,
} from './member-barcode-token.js';

describe('會員條碼', () => {
  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    vi.useFakeTimers({ now: new Date('2026-12-24T04:00:00Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('每次產生的條碼都不同，讀回同一位會員的代碼', () => {
    const code = newMemberCode();
    const first = issueMemberBarcode(code);
    const second = issueMemberBarcode(code);

    expect(first.token).not.toBe(second.token);
    expect(readMemberBarcode(first.token)).toEqual({
      code,
      issuedAt: first.issuedAt,
      nonce: first.nonce,
    });
  });

  it('60 秒到期，多給 5 秒的傳送時間', () => {
    const { expiresAt, token } = issueMemberBarcode(newMemberCode());
    const barcode = readMemberBarcode(token)!;

    expect(expiresAt).toEqual(new Date('2026-12-24T04:01:00Z'));
    vi.setSystemTime(new Date('2026-12-24T04:01:05Z'));
    expect(isMemberBarcodeExpired(barcode)).toBe(false);
    vi.setSystemTime(new Date('2026-12-24T04:01:05.001Z'));
    expect(isMemberBarcodeExpired(barcode)).toBe(true);
  });

  it('改過任何一段、換了密鑰或不是會員條碼都讀不出來', () => {
    const { token } = issueMemberBarcode('member');
    const [code, issuedAt, nonce, signature] = token.split('.');

    for (const forged of [
      ['other', issuedAt, nonce, signature].join('.'),
      [code, Number(issuedAt) + 60_000, nonce, signature].join('.'),
      [code, issuedAt, 'nonce', signature].join('.'),
      [code, issuedAt, nonce].join('.'),
      '',
      '.',
      '/ABC1234',
    ])
      expect(readMemberBarcode(forged), forged).toBeNull();

    vi.stubEnv('BETTER_AUTH_SECRET', 'other-secret');
    expect(readMemberBarcode(token)).toBeNull();
  });
});
