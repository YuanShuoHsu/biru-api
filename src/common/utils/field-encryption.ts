import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const AUTH_TAG_BYTES = 16;

// 各用途各自推導金鑰；purpose 改了舊密文就解不開
const FIELD_ENCRYPTION_PURPOSES = {
  ecpayMerchant: 'biru-ecpay-merchant-v1',
  payroll: 'biru-payroll-pii-v1',
  quantAiKey: 'biru-quant-ai-key-v1',
  quantCredential: 'biru-quant-credential-v1',
} as const;

export type FieldEncryptionPurpose = keyof typeof FIELD_ENCRYPTION_PURPOSES;

const invalidKeyEntry = (index: number, reason: string) =>
  new Error(`FIELD_ENCRYPTION_KEYS 第 ${index + 1} 項${reason}`);

export const fieldEncryptionKeys = (
  value: string | undefined = process.env.FIELD_ENCRYPTION_KEYS,
): Map<string, Buffer> => {
  if (!value) throw new Error('FIELD_ENCRYPTION_KEYS is required');
  const keys = new Map<string, Buffer>();
  value.split(',').forEach((entry, index) => {
    const [version, encoded, ...rest] = entry.trim().split(':');
    if (keys.has(version))
      throw invalidKeyEntry(index, `的版本 ${version} 重複`);
    if (!/^v[1-9]\d*$/.test(version) || encoded === undefined || rest.length)
      throw invalidKeyEntry(index, '不是 v<數字>:<base64> 格式');
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== KEY_BYTES || key.toString('base64') !== encoded)
      throw invalidKeyEntry(index, `不是 ${KEY_BYTES} bytes 的 base64`);
    keys.set(version, key);
  });
  return keys;
};

const derive = (key: Buffer, purpose: FieldEncryptionPurpose) => {
  const info = FIELD_ENCRYPTION_PURPOSES[purpose];
  return Buffer.from(hkdfSync('sha256', key, info, info, KEY_BYTES));
};

export const encryptField = (
  plaintext: string,
  purpose: FieldEncryptionPurpose = 'payroll',
) => {
  const [[version, key]] = fieldEncryptionKeys();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, derive(key, purpose), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  return [
    version,
    ...[iv, cipher.getAuthTag(), encrypted].map((part) =>
      part.toString('base64'),
    ),
  ].join('.');
};

export const fieldEncryptionVersion = (payload: string) =>
  payload.split('.', 1)[0];

export const decryptField = (
  payload: string,
  purpose: FieldEncryptionPurpose = 'payroll',
) => {
  const parts = payload.split('.');
  if (parts.length !== 4) throw new Error('加密欄位格式錯誤');
  const [version, ...encoded] = parts;
  const key = fieldEncryptionKeys().get(version);
  if (!key) throw new Error(`FIELD_ENCRYPTION_KEYS 沒有 ${version} 金鑰`);
  const [iv, tag, encrypted] = encoded.map((part) =>
    Buffer.from(part, 'base64'),
  );
  const decipher = createDecipheriv(ALGORITHM, derive(key, purpose), iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
    'utf8',
  );
};
