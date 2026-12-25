import type { ConfigService } from '@nestjs/config';

import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
  type S3ClientConfig,
  type _Error,
  type _Object,
} from '@aws-sdk/client-s3';

// https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObjects.html
const DELETE_BATCH_SIZE = 1000;

// https://supabase.com/docs/guides/storage/s3/authentication
export const createStorageClient = (
  configService: ConfigService,
  options: S3ClientConfig = {},
) =>
  new S3Client({
    ...options,
    forcePathStyle: true,
    region: configService.getOrThrow<string>('S3_REGION'),
    endpoint: configService.getOrThrow<string>('S3_ENDPOINT'),
    credentials: {
      accessKeyId: configService.getOrThrow<string>('S3_ACCESS_KEY_ID'),
      secretAccessKey: configService.getOrThrow<string>('S3_SECRET_ACCESS_KEY'),
    },
  });

export const publicUrlOf = (configService: ConfigService) =>
  configService.getOrThrow<string>('S3_PUBLIC_URL').replace(/\/+$/, '');

export const listObjects = async (
  client: S3Client,
  bucket: string,
  prefix?: string,
): Promise<_Object[]> => {
  const objects: _Object[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }),
    );
    objects.push(...(page.Contents ?? []));
    continuationToken = page.NextContinuationToken;
  } while (continuationToken);

  return objects;
};

export const deleteObjects = async (
  client: S3Client,
  bucket: string,
  keys: string[],
): Promise<_Error[]> => {
  const errors: _Error[] = [];
  for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
    const batch = keys.slice(i, i + DELETE_BATCH_SIZE);
    try {
      const { Errors = [] } = await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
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
};
