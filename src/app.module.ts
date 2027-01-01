import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import {
  AuthModule as BetterAuthModule,
  AuthService,
} from '@thallesp/nestjs-better-auth';

import { SentryModule } from '@sentry/nestjs/setup';
import type { Request } from 'express';
import { ClsModule } from 'nestjs-cls';
import { I18nModule, I18nService } from 'nestjs-i18n';
import { join } from 'node:path';

import { AttendanceModule } from './attendance/attendance.module.js';
import { AuditModule } from './audit/audit.module.js';
import { createAuth, type Auth } from './auth/index.js';
import { AuthModule } from './auth/auth.module.js';
import { runWithAuthHookState } from './auth/hooks.js';
import { createAuthI18n } from './auth/i18n.js';
import { BannersModule } from './banners/banners.module.js';
import { BulletinModule } from './bulletin/bulletin.module.js';
import { CashDevicesModule } from './cash-devices/cash-devices.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { ChecklistsModule } from './checklists/checklists.module.js';
import { throttleTracker, THROTTLERS } from './common/constants/throttle.js';
import { AuditInterceptor } from './common/interceptors/audit.interceptor.js';
import { SentryUserInterceptor } from './common/interceptors/sentry-user.interceptor.js';
import { LanguageResolver } from './common/resolvers/language.resolver.js';
import { setAuthClientIpHeader } from './common/trusted-proxy.js';
import { CouponsModule } from './coupons/coupons.module.js';
import { CustomerRewardsModule } from './customer-rewards/customer-rewards.module.js';
import { CustomerSerialsModule } from './customer-serials/customer-serials.module.js';
import { CouponsService } from './coupons/coupons.service.js';
import { DiningTablesModule } from './dining-tables/dining-tables.module.js';
import { DonateCodesModule } from './donate-codes/donate-codes.module.js';
import { DeletedRecordsModule } from './deleted-records/deleted-records.module.js';
import { DeliveryPlatformsModule } from './delivery-platforms/delivery-platforms.module.js';
import { DrizzleModule } from './drizzle/drizzle.module.js';
import { RowLevelSecurityCheckService } from './drizzle/row-level-security-check.service.js';
import { EcpayModule } from './ecpay/ecpay.module.js';
import { envSchema } from './env.validation.js';
import { EquipmentModule } from './equipment/equipment.module.js';
import { EventsModule } from './events/events.module.js';
import { GameRunsModule } from './game-runs/game-runs.module.js';
import { GcisModule } from './gcis/gcis.module.js';
import { HealthModule } from './health/health.module.js';
import { ImageStorageService } from './images/image-storage.service.js';
import { ImagesModule } from './images/images.module.js';
import type { I18nTranslations } from './generated/i18n.generated.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { KitchenStationsModule } from './kitchen-stations/kitchen-stations.module.js';
import { LeaderboardsModule } from './leaderboards/leaderboards.module.js';
import { MailsModule } from './mails/mails.module.js';
import { MemberBarcodesModule } from './member-barcodes/member-barcodes.module.js';
import { MemberTiersModule } from './member-tiers/member-tiers.module.js';
import { MailsService } from './mails/mails.service.js';
import { RolesGuard } from './menus/guards/roles.guard.js';
import { MenusModule } from './menus/menus.module.js';
import { OperatingCostsModule } from './operating-costs/operating-costs.module.js';
import { OrderLabelsModule } from './order-labels/order-labels.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { PayrollModule } from './payroll/payroll.module.js';
import { PointsModule } from './points/points.module.js';
import { PrepaidPlansModule } from './prepaid-plans/prepaid-plans.module.js';
import { PartnersModule } from './partners/partners.module.js';
import { EmailCampaignsModule } from './email-campaigns/email-campaigns.module.js';
import { PromotionsModule } from './promotions/promotions.module.js';
import { PushModule } from './push/push.module.js';
import { ReferralsModule } from './referrals/referrals.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { ReservationsModule } from './reservations/reservations.module.js';
import { ServiceCallsModule } from './service-calls/service-calls.module.js';
import { SharedCartsModule } from './shared-carts/shared-carts.module.js';
import { StoreLayoutModule } from './store-layout/store-layout.module.js';
import { StorePhotosModule } from './store-photos/store-photos.module.js';
import { TabletsModule } from './tablets/tablets.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { NameModerationService } from './users/name-moderation.service.js';
import { UsersModule } from './users/users.module.js';
import { VouchersModule } from './vouchers/vouchers.module.js';
import { WaitlistModule } from './waitlist/waitlist.module.js';

@Module({
  imports: [
    // https://docs.sentry.io/platforms/javascript/guides/nestjs/#apply-instrumentation-to-your-app
    SentryModule.forRoot(),
    AttendanceModule,
    AuditModule,
    AuthModule,
    BannersModule,
    BetterAuthModule.forRootAsync({
      imports: [CouponsModule, ImagesModule, MailsModule, UsersModule],
      inject: [
        MailsService,
        CouponsService,
        I18nService,
        ImageStorageService,
        NameModerationService,
      ],
      useFactory: (
        mailsService: MailsService,
        couponsService: CouponsService,
        i18nService: I18nService<I18nTranslations>,
        imageStorage: ImageStorageService,
        nameModeration: NameModerationService,
      ) => ({
        auth: createAuth(
          mailsService,
          couponsService,
          createAuthI18n(i18nService),
          imageStorage,
          nameModeration,
        ),
        bodyParser: { json: { limit: '2mb' }, rawBody: true },
        middleware: (req, _res, next) => {
          setAuthClientIpHeader(req);
          return runWithAuthHookState(next);
        },
      }),
    }),
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        setup: (cls, req: Request) => {
          cls.set('userAgent', req.headers['user-agent']);
        },
      },
    }),
    BulletinModule,
    CashDevicesModule,
    CatalogModule,
    ChecklistsModule,
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    CouponsModule,
    CustomerRewardsModule,
    CustomerSerialsModule,
    DeletedRecordsModule,
    DiningTablesModule,
    DonateCodesModule,
    DeliveryPlatformsModule,
    DrizzleModule,
    EcpayModule,
    EquipmentModule,
    EventEmitterModule.forRoot(),
    EventsModule,
    GameRunsModule,
    GcisModule,
    HealthModule,
    ImagesModule,
    I18nModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        fallbackLanguage: configService.getOrThrow('FALLBACK_LANGUAGE'),
        loaderOptions: {
          path: join(import.meta.dirname, '/i18n/'),
          watch: true,
        },
        typesOutputPath: join(
          import.meta.dirname,
          '../src/generated/i18n.generated.ts',
        ),
      }),
      resolvers: [LanguageResolver],
      inject: [ConfigService],
    }),
    InventoryModule,
    KitchenStationsModule,
    LeaderboardsModule,
    MailsModule,
    MemberBarcodesModule,
    MemberTiersModule,
    MenusModule,
    OperatingCostsModule,
    OrderLabelsModule,
    OrdersModule,
    OrganizationsModule,
    PayrollModule,
    PointsModule,
    PrepaidPlansModule,
    PartnersModule,
    EmailCampaignsModule,
    PromotionsModule,
    PushModule,
    ReferralsModule,
    ReportsModule,
    ScheduleModule.forRoot(),
    ReservationsModule,
    ServiceCallsModule,
    SharedCartsModule,
    StoreLayoutModule,
    StorePhotosModule,
    TabletsModule,
    TasksModule,
    ThrottlerModule.forRootAsync({
      inject: [AuthService],
      useFactory: (auth: AuthService<Auth>) => ({
        throttlers: THROTTLERS,
        getTracker: throttleTracker(auth),
      }),
    }),
    UsersModule,
    VouchersModule,
    WaitlistModule,
  ],
  providers: [
    RowLevelSecurityCheckService,
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: SentryUserInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditInterceptor,
    },
  ],
})
export class AppModule {}
