import { HttpAdapterHost } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import helmet from 'helmet';
import { I18nValidationPipe } from 'nestjs-i18n';

import { AllExceptionsFilter } from './filters/all-exceptions.filter.js';
import { trustedProxies } from './trusted-proxy.js';

export const setupApp = (
  app: NestExpressApplication,
  { origins, title }: { origins: string[]; title: string },
) => {
  app.set('trust proxy', trustedProxies());

  app.use(helmet());

  app.enableCors({ credentials: true, origin: origins });

  app.useGlobalPipes(
    new I18nValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      whitelist: true,
    }),
  );

  app.setGlobalPrefix('api');

  const adapterHost = app.get(HttpAdapterHost);
  app.useGlobalFilters(new AllExceptionsFilter(adapterHost));

  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .addGlobalResponse({
        status: 500,
        description: 'Internal server error',
      })
      .setTitle(`${title} NestJS Swagger`)
      .setDescription(`${title} API`)
      .setVersion('1.0')
      // .addTag('cats')
      .addBearerAuth()
      .build();
    const documentFactory = () => SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api', app, documentFactory);
  }

  // Render 重新部署時送 SIGTERM；不啟用則 onModuleDestroy 不會執行，量化引擎的租約要等過期才會交接
  app.enableShutdownHooks();
};
