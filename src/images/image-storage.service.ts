import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {} from 'multer';

import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type _Error,
  type _Object,
} from '@aws-sdk/client-s3';

import {
  badRequestError,
  imageStorageUnavailableError,
} from './image-errors.js';
import {
  imageVersion,
  type ImageKind,
  type SweptImageKind,
} from './image-url.js';

// https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObjects.html
const DELETE_BATCH_SIZE = 1000;
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const GOOGLE_AVATAR_HOST = /^lh\d+\.googleusercontent\.com$/;

const isGoogleAvatarUrl = (value: string) => {
  const url = URL.parse(value);

  return (
    url?.protocol === 'https:' &&
    url.href === value &&
    GOOGLE_AVATAR_HOST.test(url.host)
  );
};

@Injectable()
export class ImageStorageService {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicUrl: string;

  constructor(configService: ConfigService) {
    // https://supabase.com/docs/guides/storage/s3/authentication
    this.client = new S3Client({
      forcePathStyle: true,
      region: configService.getOrThrow<string>('S3_REGION'),
      endpoint: configService.getOrThrow<string>('S3_ENDPOINT'),
      credentials: {
        accessKeyId: configService.getOrThrow<string>('S3_ACCESS_KEY_ID'),
        secretAccessKey: configService.getOrThrow<string>(
          'S3_SECRET_ACCESS_KEY',
        ),
      },
    });
    this.bucket = configService.getOrThrow<string>('S3_BUCKET');
    this.publicUrl = configService
      .getOrThrow<string>('S3_PUBLIC_URL')
      .replace(/\/+$/, '');
  }

  requireUploaded<T extends string | null | undefined>(
    kind: ImageKind | readonly ImageKind[],
    image: T,
  ): T {
    if (
      typeof image === 'string' &&
      ![kind].flat().some((allowed) => this.isAllowedUrl(allowed, image))
    )
      throw badRequestError('imageUrlNotAllowed');

    return image;
  }

  async storeDataUrl(kind: SweptImageKind, dataUrl: string): Promise<string> {
    const [, mimeType, base64] = dataUrl.split(/^data:|;base64,/);
    const key = `${kind}/${imageVersion(dataUrl)}.${IMAGE_EXTENSIONS[mimeType]}`;
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: Buffer.from(base64, 'base64'),
          ContentType: mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );
    } catch (error) {
      throw imageStorageUnavailableError(error);
    }

    return `${this.publicUrl}/${key}`;
  }

  upload(
    kind: SweptImageKind,
    { buffer, mimetype }: Express.Multer.File,
  ): Promise<string> {
    return this.storeDataUrl(
      kind,
      `data:${mimetype};base64,${buffer.toString('base64')}`,
    );
  }

  // 收任意 https 網址會讓瀏覽者的瀏覽器連到上傳者指定的主機
  isAllowedUrl(kind: SweptImageKind, url: string): boolean {
    return (
      this.isStoredUrl(kind, url) || (kind === 'user' && isGoogleAvatarUrl(url))
    );
  }

  publicMemberImage(image: string | null): string | null {
    return image && this.isAllowedUrl('user', image) ? image : null;
  }

  private isStoredUrl(kind: SweptImageKind, url: string) {
    const key = url.slice(this.publicUrl.length);

    return (
      url.startsWith(this.publicUrl) &&
      new RegExp(`^/${kind}/[0-9a-f]{16}\\.(?:png|jpg|webp)$`).test(key)
    );
  }

  async list(prefix: string): Promise<_Object[]> {
    const objects: _Object[] = [];
    let continuationToken: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      objects.push(...(page.Contents ?? []));
      continuationToken = page.NextContinuationToken;
    } while (continuationToken);

    return objects;
  }

  async delete(keys: string[]): Promise<_Error[]> {
    const errors: _Error[] = [];
    for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
      const batch = keys.slice(i, i + DELETE_BATCH_SIZE);
      try {
        const { Errors = [] } = await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        errors.push(...Errors);
      } catch (error) {
        const Code = error instanceof Error ? error.name : 'UnknownError';
        errors.push(...batch.map((Key) => ({ Key, Code })));
      }
    }

    return errors;
  }
}
