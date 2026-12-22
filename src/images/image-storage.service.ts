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
  parseImageDataUrl,
  type ImageKind,
} from './image-url.js';

// https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObjects.html
const DELETE_BATCH_SIZE = 1000;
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
  private readonly storage: {
    client: S3Client;
    bucket: string;
    publicUrl: string;
  } | null;

  constructor(configService: ConfigService) {
    const endpoint = configService.get<string>('S3_ENDPOINT');
    const region = configService.get<string>('S3_REGION');
    const accessKeyId = configService.get<string>('S3_ACCESS_KEY_ID');
    const secretAccessKey = configService.get<string>('S3_SECRET_ACCESS_KEY');
    const bucket = configService.get<string>('S3_BUCKET');
    const publicUrl = configService.get<string>('S3_PUBLIC_URL');

    // https://supabase.com/docs/guides/storage/s3/authentication
    this.storage =
      endpoint &&
      region &&
      accessKeyId &&
      secretAccessKey &&
      bucket &&
      publicUrl
        ? {
            client: new S3Client({
              forcePathStyle: true,
              region,
              endpoint,
              credentials: { accessKeyId, secretAccessKey },
            }),
            bucket,
            publicUrl: publicUrl.replace(/\/+$/, ''),
          }
        : null;
  }

  async store<T extends string | null | undefined>(
    kind: ImageKind | 'user' | 'organization',
    image: T,
  ): Promise<T | string> {
    const parsed = image ? parseImageDataUrl(image) : null;
    if (image?.startsWith('https://') && !this.isAllowedUrl(kind, image))
      throw badRequestError('imageUrlNotAllowed');
    if (!this.storage || !image || !parsed) return image;

    const key = `${kind}/${imageVersion(image)}.${parsed.extension}`;
    try {
      await this.storage.client.send(
        new PutObjectCommand({
          Bucket: this.storage.bucket,
          Key: key,
          Body: Buffer.from(parsed.base64, 'base64'),
          ContentType: parsed.mimeType,
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      );
    } catch (error) {
      throw imageStorageUnavailableError(error);
    }

    return `${this.storage.publicUrl}/${key}`;
  }

  upload(
    kind: ImageKind | 'user' | 'organization',
    { buffer, mimetype }: Express.Multer.File,
  ): Promise<string> {
    return this.store(
      kind,
      `data:${mimetype};base64,${buffer.toString('base64')}`,
    );
  }

  // 收任意 https 網址會讓瀏覽者的瀏覽器連到上傳者指定的主機
  isAllowedUrl(
    kind: ImageKind | 'user' | 'organization',
    url: string,
  ): boolean {
    return (
      this.isStoredUrl(kind, url) || (kind === 'user' && isGoogleAvatarUrl(url))
    );
  }

  publicMemberImage(image: string | null): string | null {
    return image && this.isAllowedUrl('user', image) ? image : null;
  }

  withoutExternalUrl(image: string | null): string | null {
    return image && parseImageDataUrl(image)
      ? image
      : this.publicMemberImage(image);
  }

  private isStoredUrl(kind: ImageKind | 'user' | 'organization', url: string) {
    if (!this.storage) return false;

    const key = url.slice(this.storage.publicUrl.length);

    return (
      url.startsWith(this.storage.publicUrl) &&
      new RegExp(`^/${kind}/[0-9a-f]{16}\\.(?:png|jpg|webp)$`).test(key)
    );
  }

  async list(prefix: string): Promise<_Object[] | null> {
    if (!this.storage) return null;

    const objects: _Object[] = [];
    let continuationToken: string | undefined;
    do {
      const page = await this.storage.client.send(
        new ListObjectsV2Command({
          Bucket: this.storage.bucket,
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
    if (!this.storage) return [];

    const errors: _Error[] = [];
    for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
      const batch = keys.slice(i, i + DELETE_BATCH_SIZE);
      try {
        const { Errors = [] } = await this.storage.client.send(
          new DeleteObjectsCommand({
            Bucket: this.storage.bucket,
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
