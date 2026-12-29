import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { ConfigService } from '@nestjs/config';

import { storedMediaUrl, TEST_S3_ENV } from '../../test/fake-image-storage.js';

import { MEDIA_FILES, type MediaFileType } from './media-file.js';
import { MediaStorageService } from './media-storage.service.js';

const createService = (env: Record<string, string> = {}) =>
  new MediaStorageService({
    getOrThrow: (key: string) => ({ ...TEST_S3_ENV, ...env })[key],
  } as unknown as ConfigService);

// 只有一個空場景的最小 GLB
const glb = () => {
  const json = Buffer.from(
    JSON.stringify({ asset: { version: '2.0' }, scenes: [{}] }).padEnd(48),
  );
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + json.length, 8);
  header.writeUInt32LE(json.length, 12);
  header.write('JSON', 16, 'latin1');

  return Buffer.concat([header, json]);
};

const mp4 = () => {
  const box = Buffer.alloc(24);
  box.writeUInt32BE(box.length, 0);
  box.write('ftypisom', 4, 'latin1');
  box.write('isomavc1', 16, 'latin1');

  return box;
};

describe('MediaStorageService', () => {
  describe('上傳到 S3 相容儲存', () => {
    let server: Server;
    let service: MediaStorageService;
    let failure: number | undefined;
    const objects = new Map<
      string,
      { body: Buffer; headers: Record<string, unknown> }
    >();

    beforeAll(async () => {
      server = createServer((request, response) => {
        const { pathname } = new URL(request.url ?? '', 'http://storage');
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          if (failure) {
            response.writeHead(failure).end();
            return;
          }
          if (request.method === 'PUT') {
            objects.set(pathname, {
              body: Buffer.concat(chunks),
              headers: request.headers,
            });
            response.end();
            return;
          }

          const body = objects.get(pathname)?.body;
          if (!body?.length) {
            response.writeHead(body ? 416 : 404).end();
            return;
          }
          const [, end] = /^bytes=0-(\d+)$/.exec(request.headers.range ?? '')!;
          const part = body.subarray(0, Number(end) + 1);
          response
            .writeHead(206, {
              'Content-Range': `bytes 0-${part.length - 1}/${body.length}`,
            })
            .end(part);
        });
      });
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
      });
      const { port } = server.address() as AddressInfo;
      service = createService({ S3_ENDPOINT: `http://127.0.0.1:${port}/s3` });
    });

    afterAll(() => {
      server.close();
    });

    beforeEach(() => {
      failure = undefined;
      objects.clear();
    });

    const upload = async (type: MediaFileType, body: Buffer) => {
      const { uploadUrl, headers, url } = await service.createUpload(
        type,
        body.length,
      );
      const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers,
        body: new Uint8Array(body),
      });
      expect(response.ok).toBe(true);

      return url;
    };

    it.each([
      ['video', mp4()],
      ['model', glb()],
    ] as const)(
      '%s 用簽發的網址上傳後通過檢查，並帶類型與長期快取',
      async (type, body) => {
        const url = await upload(type, body);

        await expect(
          service.requireUploaded(type, url),
        ).resolves.toBeUndefined();
        const [[path, stored]] = objects;
        const { bucket, contentType } = MEDIA_FILES[type];
        expect(path).toBe(`/s3/${bucket}/${url.split('/').at(-1)}`);
        expect(stored.body).toEqual(body);
        expect(stored.headers).toMatchObject({
          'cache-control': 'public, max-age=31536000, immutable',
          'content-type': contentType,
        });
      },
    );

    it.each([
      ['video', glb()],
      ['model', mp4()],
      ['video', Buffer.from('ftyp')],
      ['model', Buffer.alloc(0)],
    ] as const)('%s 的內容不對時不收', async (type, body) => {
      const url = await upload(type, body);

      await expect(service.requireUploaded(type, url)).rejects.toMatchObject({
        response: { code: 'mediaFileInvalid' },
      });
    });

    it('檔案超過上限時不收', async () => {
      const url = storedMediaUrl('model');
      objects.set(`/s3${new URL(url).pathname}`, {
        body: Buffer.concat([glb(), Buffer.alloc(MEDIA_FILES.model.maxBytes)]),
        headers: {},
      });

      await expect(service.requireUploaded('model', url)).rejects.toMatchObject(
        { response: { code: 'mediaFileInvalid' } },
      );
    });

    it('還沒上傳時不收，儲存空間出錯時回 503', async () => {
      const url = storedMediaUrl('video');

      await expect(service.requireUploaded('video', url)).rejects.toMatchObject(
        { response: { code: 'mediaFileInvalid' } },
      );
      failure = 403;
      await expect(service.requireUploaded('video', url)).rejects.toMatchObject(
        { response: { code: 'imageStorageUnavailable' } },
      );
    });
  });

  it('單一媒體只在換了檔案時才讀儲存空間檢查', async () => {
    const service = createService();
    const requireUploaded = vi
      .spyOn(service, 'requireUploaded')
      .mockResolvedValue();
    const video = {
      mediaType: 'video',
      mediaUrl: storedMediaUrl('video'),
    } as const;

    expect(await service.requireSingleMedia({}, video)).toEqual({});
    expect(await service.requireSingleMedia(video, video)).toEqual(video);
    expect(requireUploaded).not.toHaveBeenCalled();

    const replaced = { ...video, mediaUrl: storedMediaUrl('video', 1) };
    expect(await service.requireSingleMedia(replaced, video)).toEqual(replaced);
    expect(requireUploaded).toHaveBeenCalledExactlyOnceWith(
      'video',
      replaced.mediaUrl,
    );
  });

  it('簽發的網址綁定檔案類型、10 分鐘內有效，不簽 checksum', async () => {
    const { uploadUrl } = await createService().createUpload('video', 1);
    const { searchParams } = new URL(uploadUrl);

    expect(searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
    expect(searchParams.get('X-Amz-Expires')).toBe('600');
    expect(uploadUrl.toLowerCase()).not.toContain('checksum');
  });

  it('每次簽發的網址都不同，並和圖片的 bucket 同一層', async () => {
    const service = createService({
      S3_PUBLIC_URL:
        'https://ref.supabase.co/storage/v1/object/public/biru-images/',
    });
    const first = await service.createUpload('model', 1);
    const second = await service.createUpload('model', 1);

    expect(first.url).toMatch(
      /^https:\/\/ref\.supabase\.co\/storage\/v1\/object\/public\/biru-models\/[0-9a-f-]{36}\.glb$/,
    );
    expect(second.url).not.toBe(first.url);
  });

  it.each(['video', 'model'] as const)('%s 超過上限時不簽發', async (type) => {
    const { maxBytes } = MEDIA_FILES[type];
    const service = createService();

    await expect(service.createUpload(type, maxBytes)).resolves.toBeDefined();
    await expect(
      service.createUpload(type, maxBytes + 1),
    ).rejects.toMatchObject({ response: { code: 'mediaFileInvalid' } });
  });

  it.each([
    ['其他網域', storedMediaUrl('video').replace('images.', 'evil.')],
    ['另一種檔案', storedMediaUrl('model')],
    ['不是系統產生的檔名', storedMediaUrl('video').replace(/[^/]+$/, 'a.mp4')],
    ['多一層路徑', storedMediaUrl('video').replace('/0', '/x/0')],
    ['帶查詢字串', `${storedMediaUrl('video')}?download`],
  ])('不收%s的網址', async (_label, url) => {
    await expect(
      createService().requireUploaded('video', url),
    ).rejects.toMatchObject({ response: { code: 'mediaUrlNotAllowed' } });
  });
});
