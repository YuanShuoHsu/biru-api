import '../instrument.js';

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';

import { setupApp } from '../common/setup-app.js';

import { QuantAppModule } from './quant-app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(QuantAppModule);

  setupApp(app, {
    origins: [process.env.NEXT_ADMIN_URL!],
    title: 'Biru Coffee Quant',
  });

  await app.listen(process.env.QUANT_PORT ?? 3004);
}

await bootstrap();
