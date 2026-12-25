import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

import { TEST_S3_ENV } from '../../test/fake-image-storage.js';

import { ImageStorageService } from './image-storage.service.js';
import { imageVersion } from './image-url.js';

const createService = (env: Record<string, string> = TEST_S3_ENV) =>
  new ImageStorageService({
    getOrThrow: (key: string) => env[key],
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

  it('data URL 上傳到 S3 相容儲存並回傳公開網址', async () => {
    const url = await createService().storeDataUrl('catalogItem', image);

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

    const stored = createService().storeDataUrl('banner', image);

    await expect(stored).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(stored).rejects.toMatchObject({
      cause: error,
      response: { code: 'imageStorageUnavailable' },
    });
  });

  it('以 path-style 連到設定的 endpoint 與 region', async () => {
    const { config } = createService()['client'];

    expect(config.forcePathStyle).toBe(true);
    expect(await config.region()).toBe('ap-northeast-1');
    expect(await config.endpoint?.()).toMatchObject({
      hostname: 's3.invalid',
      path: '/storage/v1/s3',
    });
  });

  it('公開網址結尾的斜線不會重複', async () => {
    const url = await createService({
      ...TEST_S3_ENV,
      S3_PUBLIC_URL: 'https://images.example.com/',
    }).storeDataUrl('banner', image);

    expect(url).toBe(
      `https://images.example.com/banner/${imageVersion(image)}.png`,
    );
  });

  it('相同內容得到相同網址', async () => {
    const service = createService();

    expect(await service.storeDataUrl('banner', image)).toBe(
      await service.storeDataUrl('banner', image),
    );
  });

  it.each([
    undefined,
    null,
    'https://images.example.com/banner/0123456789abcdef.png',
  ])('requireUploaded 原樣回傳 %j', (value) => {
    expect(createService().requireUploaded('banner', value)).toBe(value);
  });

  it('自家網址的 scheme 跟著 S3_PUBLIC_URL', () => {
    const service = createService({
      ...TEST_S3_ENV,
      S3_PUBLIC_URL: 'http://127.0.0.1:54321/storage/v1/object/public/images',
    });
    const path =
      '127.0.0.1:54321/storage/v1/object/public/images/user/0123456789abcdef.png';

    expect(service.isAllowedUrl('user', `http://${path}`)).toBe(true);
    expect(service.isAllowedUrl('user', `https://${path}`)).toBe(false);
  });

  it.each([
    ['空字串', ''],
    ['data URL', image],
    ['其他網域', 'https://evil.example.com/banner/0123456789abcdef.png'],
    ['http', 'http://images.example.com/banner/0123456789abcdef.png'],
    ['其他種類', 'https://images.example.com/catalogItem/0123456789abcdef.png'],
    ['不是產生的 key', 'https://images.example.com/banner/photo.png'],
    ['多一層路徑', 'https://images.example.com/banner/x/0123456789abcdef.png'],
  ])('requireUploaded 以 imageUrlNotAllowed 拒絕%s', (_label, value) => {
    expect(() => createService().requireUploaded('banner', value)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'imageUrlNotAllowed' }),
      }),
    );
  });

  it.each([
    ['user', 'https://lh3.googleusercontent.com/a/photo', true],
    ['user', 'https://images.example.com/user/0123456789abcdef.webp', true],
    [
      'organization',
      'https://images.example.com/organization/0123456789abcdef.webp',
      true,
    ],
    ['user', 'https://tracker.example.com/a.png', false],
    ['user', 'http://lh3.googleusercontent.com/a/photo', false],
    [
      'user',
      'https://images.example.com/organization/0123456789abcdef.webp',
      false,
    ],
    ['organization', 'https://lh3.googleusercontent.com/a/photo', false],
    [
      'organization',
      'https://images.example.com/user/0123456789abcdef.webp',
      false,
    ],
  ] as const)('%s 的 %s 是否接受：%s', (kind, url, allowed) => {
    expect(createService().isAllowedUrl(kind, url)).toBe(allowed);
  });

  it.each([
    'https://images.example.com/user/0123456789abcdef.webp',
    'https://lh3.googleusercontent.com/a/avatar=s96-c',
  ])('公開自家儲存空間與 Google 的會員頭像 %s', (image) => {
    expect(createService().publicMemberImage(image)).toBe(image);
  });

  it.each([
    'data:image/png;base64,iVBORw0KGgo=',
    'https://tracker.example.com/a.png',
    'https://images.example.com/banner/0123456789abcdef.webp',
    'https://images.example.com.evil.com/user/0123456789abcdef.webp',
    'https://lh3.googleusercontent.com.evil.com/a/avatar',
    'https://lh3.googleusercontent.com:8443/a/avatar',
    'https://lh3.googleusercontent.com/a/avatar\n',
    'https://evil.com/?https://lh3.googleusercontent.com/a',
    null,
  ])('不公開其他來源的會員頭像 %s', (image) => {
    expect(createService().publicMemberImage(image)).toBeNull();
  });

  it('上傳的檔案以內容的類型存到該種類底下', async () => {
    const buffer = Buffer.from('iVBORw0KGgo=', 'base64');

    const url = await createService().upload('catalogItem', {
      buffer,
      mimetype: 'image/png',
    } as Express.Multer.File);

    expect(url).toBe(
      `https://images.example.com/catalogItem/${imageVersion(image)}.png`,
    );
  });
});
