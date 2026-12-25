import { imageVersion, type SweptImageKind } from '../src/images/image-url.js';
import { ImageStorageService } from '../src/images/image-storage.service.js';
import { MEDIA_FILES, type MediaFileType } from '../src/images/media-file.js';
import { MediaStorageService } from '../src/images/media-storage.service.js';

export const TEST_S3_ENV: Record<string, string> = {
  S3_ENDPOINT: 'https://s3.invalid/storage/v1/s3',
  S3_REGION: 'ap-northeast-1',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  S3_BUCKET: 'biru-images',
  S3_PUBLIC_URL: 'https://images.example.com',
};

export const storedImageUrl = (kind: SweptImageKind, version = 'image') =>
  `${TEST_S3_ENV.S3_PUBLIC_URL}/${kind}/${imageVersion(version)}.png`;

export class FakeImageStorageService extends ImageStorageService {
  constructor() {
    super({ getOrThrow: (key: string) => TEST_S3_ENV[key] } as never);
  }

  override storeDataUrl(
    kind: SweptImageKind,
    dataUrl: string,
  ): Promise<string> {
    return Promise.resolve(storedImageUrl(kind, dataUrl));
  }

  override list(): ReturnType<ImageStorageService['list']> {
    return Promise.resolve([]);
  }

  override delete(): ReturnType<ImageStorageService['delete']> {
    return Promise.resolve([]);
  }
}

export const storedMediaUrl = (type: MediaFileType, index = 0) =>
  `${TEST_S3_ENV.S3_PUBLIC_URL}/${MEDIA_FILES[type].bucket}/00000000-0000-4000-8000-${String(index).padStart(12, '0')}.${MEDIA_FILES[type].extension}`;

export class FakeMediaStorageService extends MediaStorageService {
  constructor() {
    super({ getOrThrow: (key: string) => TEST_S3_ENV[key] } as never);
  }

  override requireUploaded(): Promise<void> {
    return Promise.resolve();
  }

  override list(): ReturnType<MediaStorageService['list']> {
    return Promise.resolve([]);
  }

  override delete(): ReturnType<MediaStorageService['delete']> {
    return Promise.resolve([]);
  }
}
