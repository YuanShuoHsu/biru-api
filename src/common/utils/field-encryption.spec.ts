import { randomBytes } from 'node:crypto';

import {
  decryptField,
  encryptField,
  fieldEncryptionKeys,
  fieldEncryptionVersion,
} from './field-encryption.js';

const key = () => randomBytes(32).toString('base64');

describe('field encryption', () => {
  const v2 = key();

  beforeEach(() => {
    vi.stubEnv('FIELD_ENCRYPTION_KEYS', `v2:${v2}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('tags new ciphertext with the first key and decrypts it', () => {
    const payload = encryptField('secret', 'quantCredential');

    expect(payload.split('.')).toHaveLength(4);
    expect(payload.startsWith('v2.')).toBe(true);
    expect(decryptField(payload, 'quantCredential')).toBe('secret');
  });

  it('decrypts older versions after a new key is put first', () => {
    const payload = encryptField('secret', 'quantAiKey');

    vi.stubEnv('FIELD_ENCRYPTION_KEYS', `v3:${key()},v2:${v2}`);
    expect(encryptField('secret', 'quantAiKey').startsWith('v3.')).toBe(true);
    expect(decryptField(payload, 'quantAiKey')).toBe('secret');
  });

  it('rejects a version that is no longer configured', () => {
    const payload = encryptField('secret');

    vi.stubEnv('FIELD_ENCRYPTION_KEYS', `v3:${key()}`);
    expect(() => decryptField(payload)).toThrow('v2');
  });

  it('isolates purposes', () => {
    const payload = encryptField('secret', 'quantCredential');

    expect(() => decryptField(payload, 'quantAiKey')).toThrow();
    expect(() => decryptField(payload, 'payroll')).toThrow();
  });

  it('does not use BETTER_AUTH_SECRET', () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    const payload = encryptField('secret');

    vi.stubEnv('BETTER_AUTH_SECRET', undefined);
    expect(decryptField(payload)).toBe('secret');
  });

  it('reads the version a payload was encrypted with', () => {
    expect(fieldEncryptionVersion(encryptField('secret'))).toBe('v2');
  });

  it('rejects ciphertext relabelled with another configured version', () => {
    vi.stubEnv('FIELD_ENCRYPTION_KEYS', `v3:${key()},v2:${v2}`);
    const payload = encryptField('secret');

    expect(() => decryptField(payload.replace(/^v3\./, 'v2.'))).toThrow();
  });

  it('rejects a truncated auth tag', () => {
    const [version, iv, tag, encrypted] = encryptField('secret').split('.');
    const truncated = Buffer.from(tag, 'base64').subarray(0, 12);

    expect(() =>
      decryptField(
        [version, iv, truncated.toString('base64'), encrypted].join('.'),
      ),
    ).toThrow();
  });

  it.each([['a.b'], ['iv.tag.unversioned'], ['v2.a.b.c.d']])(
    'rejects ciphertext with the wrong number of parts: %s',
    (payload) => {
      expect(() => decryptField(payload)).toThrow('加密欄位格式錯誤');
    },
  );

  it.each([[undefined], ['']])('requires keys, not %j', (keys) => {
    vi.stubEnv('FIELD_ENCRYPTION_KEYS', keys);

    expect(() => fieldEncryptionKeys()).toThrow(
      'FIELD_ENCRYPTION_KEYS is required',
    );
    expect(() => encryptField('secret')).toThrow(
      'FIELD_ENCRYPTION_KEYS is required',
    );
  });

  it.each([
    ['a duplicated version', `v2:${v2},v2:${key()}`],
    ['a version that is not v<number>', `key2:${v2}`],
    ['a key that is not 32 bytes', `v2:${randomBytes(16).toString('base64')}`],
    ['a key that is not base64', `v2:${'!'.repeat(44)}`],
    ['an empty entry', `v2:${v2},`],
    ['a missing key', 'v2'],
    ['a version with a leading zero', `v02:${v2}`],
    ['blank keys', '  '],
    ['the removed legacy entry', `v2:${v2},legacy`],
  ])('rejects %s', (_, keys) => {
    expect(() => fieldEncryptionKeys(keys)).toThrow('FIELD_ENCRYPTION_KEYS');
  });
});
