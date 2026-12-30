import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';

import { SentryModule } from '@sentry/nestjs/setup';
import {
  AuthModule as BetterAuthModule,
  AuthService,
} from '@thallesp/nestjs-better-auth';
import { I18nModule } from 'nestjs-i18n';
import { join } from 'node:path';

import type { Auth } from '../auth/index.js';
import { THROTTLERS, throttleTracker } from '../common/constants/throttle.js';
import { SentryUserInterceptor } from '../common/interceptors/sentry-user.interceptor.js';
import { LanguageResolver } from '../common/resolvers/language.resolver.js';
import { DrizzleModule } from '../drizzle/drizzle.module.js';
import { quantEnvSchema } from '../env.validation.js';

import { quantAuth } from './quant-auth.js';
import { QuantModule } from './quant.module.js';

@Module({
  imports: [
    SentryModule.forRoot(),
    BetterAuthModule.forRoot({ auth: quantAuth, disableControllers: true }),
    ConfigModule.forRoot({ isGlobal: true, validationSchema: quantEnvSchema }),
    DrizzleModule,
    EventEmitterModule.forRoot(),
    I18nModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        fallbackLanguage: configService.getOrThrow('FALLBACK_LANGUAGE'),
        loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
      }),
      resolvers: [LanguageResolver],
    }),
    QuantModule,
    ScheduleModule.forRoot(),
    ThrottlerModule.forRootAsync({
      inject: [AuthService],
      useFactory: (auth: AuthService<Auth>) => ({
        throttlers: THROTTLERS,
        getTracker: throttleTracker(auth),
      }),
    }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: SentryUserInterceptor },
  ],
})
export class QuantAppModule {}
