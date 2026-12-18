import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';

import request from 'supertest';
import type { App } from 'supertest/types.js';

import { IMAGE_UPLOAD_MAX_BYTES } from '../common/constants/image.js';
import { AdminGuard } from '../common/guards/admin.guard.js';
import { ROLES_KEY } from '../menus/decorators/roles.decorator.js';

import { ImageStorageService } from './image-storage.service.js';
import { ImageUploadsController } from './image-uploads.controller.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

describe('ImageUploadsController', () => {
  let app: INestApplication<App>;
  const upload = vi.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ImageUploadsController],
      providers: [{ provide: ImageStorageService, useValue: { upload } }],
    })
      .overrideGuard(AdminGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    upload.mockReset().mockResolvedValue('https://images.example.com/x.png');
  });

  it.each([
    ['/images/banner', 'banner'],
    ['/images/organization', 'organization'],
    ['/organizations/store/images/menuItem', 'menuItem'],
    ['/organizations/store/images/ingredient', 'ingredient'],
    ['/organizations/store/logo', 'organization'],
    ['/users/me/image', 'user'],
  ])('%s 以 %s 上傳並回傳網址', async (path, kind) => {
    const response = await request(app.getHttpServer())
      .post(path)
      .attach('file', PNG, {
        filename: 'photo.bin',
        contentType: 'application/octet-stream',
      })
      .expect(201);

    expect(response.body).toEqual({ url: 'https://images.example.com/x.png' });
    expect(upload).toHaveBeenCalledWith(
      kind,
      expect.objectContaining({ mimetype: 'image/png' }),
    );
  });

  it.each([
    ['/images/menuItem'],
    ['/images/user'],
    ['/organizations/store/images/banner'],
    ['/images/ingredient'],
  ])('%s 不是該路由的種類時回 400', async (path) => {
    await request(app.getHttpServer())
      .post(path)
      .attach('file', PNG, 'photo.png')
      .expect(400);

    expect(upload).not.toHaveBeenCalled();
  });

  it('內容不是 PNG、JPEG 或 WebP 時以 imageFileInvalid 拒絕，不看宣告的類型', async () => {
    const response = await request(app.getHttpServer())
      .post('/images/banner')
      .attach(
        'file',
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        {
          filename: 'photo.png',
          contentType: 'image/png',
        },
      )
      .expect(400);

    expect(response.body).toMatchObject({ code: 'imageFileInvalid' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('沒有檔案時以 imageFileInvalid 拒絕', async () => {
    const response = await request(app.getHttpServer())
      .post('/images/banner')
      .field('file', 'not a file')
      .expect(400);

    expect(response.body).toMatchObject({ code: 'imageFileInvalid' });
  });

  it('超過上限時以 imageFileInvalid 拒絕且不上傳', async () => {
    const response = await request(app.getHttpServer())
      .post('/images/banner')
      .attach(
        'file',
        Buffer.concat([PNG, Buffer.alloc(IMAGE_UPLOAD_MAX_BYTES)]),
        'photo.png',
      )
      .expect(400);

    expect(response.body).toMatchObject({ code: 'imageFileInvalid' });
    expect(upload).not.toHaveBeenCalled();
  });

  it('剛好 1 MB 的檔案可以上傳', async () => {
    await request(app.getHttpServer())
      .post('/images/banner')
      .attach(
        'file',
        Buffer.concat([PNG, Buffer.alloc(IMAGE_UPLOAD_MAX_BYTES - PNG.length)]),
        'photo.png',
      )
      .expect(201);
  });

  it('多於一個檔案時以 imageFileInvalid 拒絕', async () => {
    const response = await request(app.getHttpServer())
      .post('/images/banner')
      .attach('file', PNG, 'a.png')
      .attach('file', PNG, 'b.png')
      .expect(400);

    expect(response.body).toMatchObject({ code: 'imageFileInvalid' });
  });
});

describe('ImageUploadsController 權限', () => {
  const metadataOf = (key: string, handler: string): unknown =>
    Reflect.getMetadata(
      key,
      Object.getOwnPropertyDescriptor(ImageUploadsController.prototype, handler)
        ?.value as object,
    );

  it('平台管理員的種類以 AdminGuard 把關', () => {
    expect(metadataOf(GUARDS_METADATA, 'uploadAdmin')).toEqual([AdminGuard]);
  });

  it.each([
    [
      'uploadMenu',
      { menu: { actions: ['create', 'update'], connector: 'OR' } },
    ],
    [
      'uploadIngredient',
      { inventory: { actions: ['create', 'update'], connector: 'OR' } },
    ],
    ['uploadLogo', { organization: ['update'] }],
  ])('%s 依門市權限把關', (handler, action) => {
    expect(metadataOf(ROLES_KEY, handler)).toEqual({
      action,
      organizationParam: 'organizationSlug',
    });
  });

  it('頭像只要登入，不限角色', () => {
    expect(metadataOf(ROLES_KEY, 'uploadAvatar')).toBeUndefined();
    expect(metadataOf(GUARDS_METADATA, 'uploadAvatar')).toBeUndefined();
  });
});
