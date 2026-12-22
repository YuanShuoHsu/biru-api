import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import { ImageStorageService } from './image-storage.service.js';
import { imageVersion } from './image-url.js';

const S3_ENV = {
  S3_ENDPOINT: 'https://project.storage.supabase.co/storage/v1/s3',
  S3_REGION: 'ap-northeast-1',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  S3_BUCKET: 'biru-images',
  S3_PUBLIC_URL: 'https://images.example.com',
};

const createService = (env: Record<string, string | undefined>) =>
  new ImageStorageService({
    get: (key: string) => env[key],
  } as unknown as ConfigService);

describe('ImageStorageService', () => {
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  let send: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('設定齊全時上傳到 S3 相容儲存並回傳公開網址', async () => {
    const url = await createService(S3_ENV).store('catalogItem', image);

    expect(url).toBe(
      `https://images.example.com/catalogItem/${imageVersion(image)}.png`,
    );
    expect(send).toHaveBeenCalledOnce();
    const [command] = send.mock.calls[0] as [PutObjectCommand];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toEqual({
      Bucket: 'biru-images',
      Key: `catalogItem/${imageVersion(image)}.png`,
      Body: Buffer.from('iVBORw0KGgo=', 'base64'),
      ContentType: 'image/png',
      CacheControl: 'public, max-age=31536000, immutable',
    });
  });

  it('上傳到儲存空間失敗時回 503', async () => {
    const error = new Error('connect ECONNREFUSED');
    send.mockRejectedValueOnce(error);

    const stored = createService(S3_ENV).store('banner', image);

    await expect(stored).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(stored).rejects.toMatchObject({
      cause: error,
      response: { code: 'imageStorageUnavailable' },
    });
  });

  it('以 path-style 連到設定的 endpoint 與 region', async () => {
    const { config } = createService(S3_ENV)['storage']!.client;

    expect(config.forcePathStyle).toBe(true);
    expect(await config.region()).toBe('ap-northeast-1');
    expect(await config.endpoint?.()).toMatchObject({
      hostname: 'project.storage.supabase.co',
      path: '/storage/v1/s3',
    });
  });

  it('公開網址結尾的斜線不會重複', async () => {
    const url = await createService({
      ...S3_ENV,
      S3_PUBLIC_URL: 'https://images.example.com/',
    }).store('banner', image);

    expect(url).toBe(
      `https://images.example.com/banner/${imageVersion(image)}.png`,
    );
  });

  it('相同內容得到相同網址', async () => {
    const service = createService(S3_ENV);

    expect(await service.store('banner', image)).toBe(
      await service.store('banner', image),
    );
  });

  it.each(Object.keys(S3_ENV))('缺少 %s 時原樣回傳且不上傳', async (key) => {
    expect(
      await createService({ ...S3_ENV, [key]: undefined }).store(
        'banner',
        image,
      ),
    ).toBe(image);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    'https://images.example.com/banner/0123456789abcdef.png',
    'data:image/bmp;base64,Qk0=',
  ])('%j 不是圖片 data URL，原樣回傳且不上傳', async (value) => {
    expect(await createService(S3_ENV).store('banner', value)).toBe(value);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['其他網域', 'https://evil.example.com/banner/0123456789abcdef.png'],
    ['其他種類', 'https://images.example.com/catalogItem/0123456789abcdef.png'],
    ['不是產生的 key', 'https://images.example.com/banner/photo.png'],
    ['多一層路徑', 'https://images.example.com/banner/x/0123456789abcdef.png'],
  ])('%s的 https 網址以 imageUrlNotAllowed 拒絕', async (_label, value) => {
    await expect(
      createService(S3_ENV).store('banner', value),
    ).rejects.toMatchObject({ response: { code: 'imageUrlNotAllowed' } });
    expect(send).not.toHaveBeenCalled();
  });

  it('沒有設定儲存空間時拒絕所有 https 網址', async () => {
    await expect(
      createService({}).store(
        'banner',
        'https://images.example.com/banner/0123456789abcdef.png',
      ),
    ).rejects.toMatchObject({ response: { code: 'imageUrlNotAllowed' } });
  });

  it.each([
    ['user', 'https://lh3.googleusercontent.com/a/photo'],
    ['user', 'https://images.example.com/user/0123456789abcdef.webp'],
    [
      'organization',
      'https://images.example.com/organization/0123456789abcdef.webp',
    ],
  ] as const)('%s 收 %s', async (kind, image) => {
    expect(await createService(S3_ENV).store(kind, image)).toBe(image);
  });

  it.each([
    ['user', 'https://tracker.example.com/a.png'],
    ['user', 'https://images.example.com/organization/0123456789abcdef.webp'],
    ['organization', 'https://lh3.googleusercontent.com/a/photo'],
    ['organization', 'https://images.example.com/user/0123456789abcdef.webp'],
  ] as const)('%s 拒絕 %s', async (kind, image) => {
    await expect(
      createService(S3_ENV).store(kind, image),
    ).rejects.toMatchObject({ response: { code: 'imageUrlNotAllowed' } });
  });

  it.each([
    'https://images.example.com/user/0123456789abcdef.webp',
    'https://lh3.googleusercontent.com/a/avatar=s96-c',
  ])('公開自家儲存空間與 Google 的會員頭像 %s', (image) => {
    expect(createService(S3_ENV).publicMemberImage(image)).toBe(image);
  });

  it.each([
    'https://tracker.example.com/a.png',
    'https://images.example.com/banner/0123456789abcdef.webp',
    'https://images.example.com.evil.com/user/0123456789abcdef.webp',
    'https://lh3.googleusercontent.com.evil.com/a/avatar',
    'https://lh3.googleusercontent.com:8443/a/avatar',
    'https://lh3.googleusercontent.com/a/avatar\n',
    'https://evil.com/?https://lh3.googleusercontent.com/a',
    null,
  ])('不公開其他來源的會員頭像 %s', (image) => {
    expect(createService(S3_ENV).publicMemberImage(image)).toBeNull();
  });

  it('上傳的檔案以內容的類型存到該種類底下', async () => {
    const buffer = Buffer.from('iVBORw0KGgo=', 'base64');

    const url = await createService(S3_ENV).upload('catalogItem', {
      buffer,
      mimetype: 'image/png',
    } as Express.Multer.File);

    expect(url).toBe(
      `https://images.example.com/catalogItem/${imageVersion(image)}.png`,
    );
  });

  it('沒有設定儲存空間時上傳回傳 data URL', async () => {
    const url = await createService({}).upload('banner', {
      buffer: Buffer.from('iVBORw0KGgo=', 'base64'),
      mimetype: 'image/png',
    } as Express.Multer.File);

    expect(url).toBe(image);
    expect(send).not.toHaveBeenCalled();
  });
});
