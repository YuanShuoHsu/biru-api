import './instrument.js';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';

import cookieParser from 'cookie-parser';
import { join } from 'node:path';

import { AppModule } from './app.module.js';
import { setupApp } from './common/setup-app.js';
import { rateLimitEnabled } from './common/trusted-proxy.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });

  app.useStaticAssets(join(import.meta.dirname, '..', 'public'));

  if (process.env.NODE_ENV === 'production' && !rateLimitEnabled())
    new Logger('RateLimit').warn(
      'CLIENT_IP_HEADER 與 TRUSTED_PROXIES 都未設定：Nest 的限流全部停用，better-auth 只剩登入、註冊等內建限流，且全平台共用同一個桶',
    );

  app.use(cookieParser());

  setupApp(app, {
    origins: [process.env.NEXT_URL!, process.env.NEXT_ADMIN_URL!],
    title: 'Biru Coffee',
  });

  await app.listen(process.env.PORT ?? 3001);
}

await bootstrap();
