import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  GetObjectCommand,
  PutObjectCommand,
  S3ServiceException,
  type S3Client,
  type _Error,
  type _Object,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { v4 as uuidv4 } from 'uuid';

import type { SingleMediaDto } from './dto/single-media.dto.js';
import {
  badRequestError,
  imageStorageUnavailableError,
} from './image-errors.js';
import { MEDIA_FILES, type MediaFileType } from './media-file.js';
import {
  createStorageClient,
  deleteObjects,
  listObjects,
  publicUrlOf,
} from './storage-objects.js';

const UPLOAD_URL_TTL_SECONDS = 10 * 60;
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const SIGNATURE_BYTES = 12;
const UUID_PATTERN = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';

export type MediaUpload = {
  uploadUrl: string;
  headers: Record<string, string>;
  url: string;
};

@Injectable()
export class MediaStorageService {
  private readonly client: S3Client;
  private readonly imagesUrl: string;

  constructor(configService: ConfigService) {
    // 預設會把空內容的 checksum 簽進上傳網址，瀏覽器送出真正的檔案時就對不上
    this.client = createStorageClient(configService, {
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
    this.imagesUrl = publicUrlOf(configService);
  }

  async createUpload(type: MediaFileType, size: number): Promise<MediaUpload> {
    const { bucket, contentType, extension, maxBytes } = MEDIA_FILES[type];
    if (size > maxBytes) throw badRequestError('mediaFileInvalid');

    const key = `${uuidv4()}.${extension}`;
    // https://supabase.com/docs/guides/storage/s3/compatibility
    const uploadUrl = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
      }),
      {
        expiresIn: UPLOAD_URL_TTL_SECONDS,
        signableHeaders: new Set(['host', 'content-type']),
      },
    );

    return {
      uploadUrl,
      headers: { 'Content-Type': contentType, 'Cache-Control': CACHE_CONTROL },
      url: `${this.bucketUrl(type)}/${key}`,
    };
  }

  async requireUploaded(type: MediaFileType, url: string): Promise<void> {
    const { bucket, maxBytes, signature } = MEDIA_FILES[type];
    const { size, head } = await this.readHead(bucket, this.keyOf(type, url));

    if (
      size > maxBytes ||
      head.toString('latin1', signature.offset, signature.offset + 4) !==
        signature.text
    )
      throw badRequestError('mediaFileInvalid');
  }

  // 沒帶的欄位回傳 undefined，更新時就不會動到
  async requireSingleMedia(
    { mediaType, mediaUrl }: Partial<SingleMediaDto>,
    stored?: Pick<SingleMediaDto, 'mediaType' | 'mediaUrl'>,
  ): Promise<Pick<SingleMediaDto, 'mediaType' | 'mediaUrl'>> {
    if (mediaType === undefined && mediaUrl === undefined) return {};
    if (mediaType === 'image' && !mediaUrl)
      return { mediaType, mediaUrl: null };
    if (!mediaType || mediaType === 'image' || !mediaUrl)
      throw badRequestError('mediaUrlNotAllowed');

    if (stored?.mediaType !== mediaType || stored.mediaUrl !== mediaUrl)
      await this.requireUploaded(mediaType, mediaUrl);

    return { mediaType, mediaUrl };
  }

  list(type: MediaFileType): Promise<_Object[]> {
    return listObjects(this.client, MEDIA_FILES[type].bucket);
  }

  delete(type: MediaFileType, keys: string[]): Promise<_Error[]> {
    return deleteObjects(this.client, MEDIA_FILES[type].bucket, keys);
  }

  // S3_PUBLIC_URL 的最後一段是圖片的 bucket，影片和模型的 bucket 和它同一層
  private bucketUrl(type: MediaFileType) {
    return new URL(MEDIA_FILES[type].bucket, this.imagesUrl).href;
  }

  private keyOf(type: MediaFileType, url: string): string {
    const prefix = `${this.bucketUrl(type)}/`;
    const key = url.slice(prefix.length);
    if (
      !url.startsWith(prefix) ||
      !new RegExp(`^${UUID_PATTERN}\\.${MEDIA_FILES[type].extension}$`).test(
        key,
      )
    )
      throw badRequestError('mediaUrlNotAllowed');

    return key;
  }

  private async readHead(bucket: string, key: string) {
    try {
      const { Body, ContentRange } = await this.client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          Range: `bytes=0-${SIGNATURE_BYTES - 1}`,
        }),
      );

      return {
        size: Number(ContentRange?.split('/')[1]),
        head: Buffer.from((await Body?.transformToByteArray()) ?? []),
      };
    } catch (error) {
      // 404 是還沒上傳，416 是空檔案
      if (
        error instanceof S3ServiceException &&
        [404, 416].includes(error.$metadata.httpStatusCode ?? 0)
      )
        throw badRequestError('mediaFileInvalid');
      throw imageStorageUnavailableError(error);
    }
  }
}
