import {
  unsubscribeToken,
  verifyUnsubscribeToken,
} from './unsubscribe-token.js';

describe('取消訂閱連結的簽章', () => {
  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('只認自己簽的會員', () => {
    const token = unsubscribeToken('ann');
    const [, signature] = token.split('.');
    const bob = Buffer.from('bob').toString('base64url');

    expect(verifyUnsubscribeToken(token)).toBe('ann');
    expect(verifyUnsubscribeToken(`${bob}.${signature}`)).toBeNull();
    for (const broken of ['', 'ann', `${token.slice(0, -1)}`, '.'])
      expect(verifyUnsubscribeToken(broken)).toBeNull();
  });

  it('換了密鑰就失效', () => {
    const token = unsubscribeToken('ann');
    vi.stubEnv('BETTER_AUTH_SECRET', 'another');

    expect(verifyUnsubscribeToken(token)).toBeNull();
  });
});
