import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Interval } from '@nestjs/schedule';

import { createHash } from 'node:crypto';

import { and, eq, inArray } from 'drizzle-orm';

import { DAY_MS } from '../common/constants/timezone.js';
import { findSpecialHours } from '../common/utils/organizations.js';
import {
  type DeliveryPlatformStore,
  deliveryPlatformStore,
} from '../db/schema/delivery-platforms.js';
import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import {
  MENU_UPDATED_EVENT,
  type MenuUpdatedEvent,
} from '../events/menu-updated.event.js';
import { PublicMenusService } from '../menus/menus-public.service.js';

import {
  type DeliveryHours,
  SPECIAL_HOURS_DAYS,
  toDeliveryHours,
} from './delivery-hours.js';
import {
  type DeliveryMenu,
  type DeliveryMenuEntry,
  flattenDeliveryMenu,
  toDeliveryMenu,
  unavailableCodesOf,
} from './delivery-menu.js';
import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import { FoodpandaService } from './foodpanda.service.js';
import { UberEatsService } from './uber-eats.service.js';

const SYNC_INTERVAL_MS = 5 * 60 * 1000;

const withoutAvailability = (entry: DeliveryMenuEntry): DeliveryMenuEntry => ({
  ...entry,
  groups: entry.groups.map((group) => ({
    ...group,
    options: group.options.map(withoutAvailability),
  })),
  isAvailable: true,
});

// 售完另外送，不算在內，才不會每次售完都重送整份菜單
const hashOf = ({ categories }: DeliveryMenu, hours: DeliveryHours): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        categories.map(({ items, ...category }) => ({
          ...category,
          items: items.map(withoutAvailability),
        })),
        hours,
      ]),
    )
    .digest('hex');

@Injectable()
export class DeliveryMenuSyncService {
  private readonly logger = new Logger(DeliveryMenuSyncService.name);
  private readonly syncing = new Map<string, Promise<void>>();
  private readonly requested = new Set<string>();

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly deliveryPlatformsService: DeliveryPlatformsService,
    private readonly foodpandaService: FoodpandaService,
    private readonly publicMenusService: PublicMenusService,
    private readonly uberEatsService: UberEatsService,
  ) {}

  @OnEvent(MENU_UPDATED_EVENT, { async: true })
  async onMenuUpdated({ organizationId }: MenuUpdatedEvent): Promise<void> {
    await this.sync(organizationId);
  }

  // 營業時間、供應時段與上次沒送成功的，都由定時比對補上
  @Interval(SYNC_INTERVAL_MS)
  async syncAll(): Promise<void> {
    try {
      const organizations = new Set(
        (await this.findStores()).map(({ organizationId }) => organizationId),
      );
      for (const organizationId of organizations)
        await this.sync(organizationId);
    } catch (error) {
      this.logger.error(error);
    }
  }

  // 同一間門市一次只送一輪；送的期間又有變動就再送一輪
  sync(organizationId: string): Promise<void> {
    this.requested.add(organizationId);
    const running = this.syncing.get(organizationId);
    if (running) return running;

    const run = this.run(organizationId).finally(() =>
      this.syncing.delete(organizationId),
    );
    this.syncing.set(organizationId, run);
    return run;
  }

  private async run(organizationId: string): Promise<void> {
    while (this.requested.delete(organizationId))
      try {
        const stores = await this.findStores(organizationId);
        if (!stores.length) return;

        const [menu, hours] = await this.load(organizationId);
        for (const store of stores) await this.syncStore(store, menu, hours);
      } catch (error) {
        this.logger.error(error);
      }
  }

  private async findStores(
    organizationId?: string,
  ): Promise<DeliveryPlatformStore[]> {
    const platforms = this.deliveryPlatformsService.availablePlatforms();
    if (!platforms.length) return [];

    return this.db
      .select()
      .from(deliveryPlatformStore)
      .where(
        and(
          inArray(deliveryPlatformStore.platform, platforms),
          eq(deliveryPlatformStore.isEnabled, true),
          organizationId
            ? eq(deliveryPlatformStore.organizationId, organizationId)
            : undefined,
        ),
      );
  }

  private async load(
    organizationId: string,
  ): Promise<[DeliveryMenu, DeliveryHours]> {
    const now = new Date();
    const [found, org, specialHours] = await Promise.all([
      this.publicMenusService.findOrderMenu(organizationId, DEFAULT_LANGUAGE),
      this.db.query.organization.findFirst({
        where: eq(organization.id, organizationId),
        columns: {
          closedAt: true,
          comingSoon: true,
          openingDate: true,
          openingHours: true,
        },
      }),
      findSpecialHours(
        this.db,
        organizationId,
        new Date(now.getTime() - DAY_MS),
        new Date(now.getTime() + SPECIAL_HOURS_DAYS * DAY_MS),
      ),
    ]);
    if (!found || !org)
      throw new Error(`門市 ${organizationId} 沒有菜單可以同步`);

    return [
      toDeliveryMenu(found, now),
      toDeliveryHours(org, specialHours, now),
    ];
  }

  private async syncStore(
    store: DeliveryPlatformStore,
    menu: DeliveryMenu,
    hours: DeliveryHours,
  ): Promise<void> {
    const { externalStoreId, organizationId, platform } = store;
    const service =
      platform === 'UberEats' ? this.uberEatsService : this.foodpandaService;
    const save = (values: Partial<DeliveryPlatformStore>) =>
      this.db
        .update(deliveryPlatformStore)
        .set(values)
        .where(
          and(
            eq(deliveryPlatformStore.organizationId, organizationId),
            eq(deliveryPlatformStore.platform, platform),
            eq(deliveryPlatformStore.externalStoreId, externalStoreId),
          ),
        );

    try {
      const menuHash = hashOf(menu, hours);
      if (menuHash !== store.menuHash) {
        const soldOutCodes = await service.uploadMenu(
          externalStoreId,
          menu,
          hours,
        );
        await save({
          menuHash,
          menuSyncError: null,
          menuSyncedAt: new Date(),
          soldOutCodes,
        });
        if (menu.omitted.length)
          this.logger.warn(
            `${platform} 的菜單沒有列入（必選的選項在平台上選不了）：${menu.omitted.join('、')}`,
          );
        return;
      }

      const flat = flattenDeliveryMenu(menu);
      const soldOutCodes = unavailableCodesOf(flat);
      const isListed = (code: string) =>
        flat.items.has(code) || flat.options.has(code);
      const soldOut = soldOutCodes.filter(
        (code) => !store.soldOutCodes.includes(code),
      );
      const backInStock = store.soldOutCodes.filter(
        (code) => isListed(code) && !soldOutCodes.includes(code),
      );
      if (!soldOut.length && !backInStock.length && !store.menuSyncError)
        return;

      await service.setAvailability(externalStoreId, soldOut, false, flat);
      await service.setAvailability(externalStoreId, backInStock, true, flat);
      await save({
        menuSyncError: null,
        menuSyncedAt: new Date(),
        soldOutCodes,
      });
    } catch (error) {
      const menuSyncError =
        error instanceof Error ? error.message : String(error);
      // 每 5 分鐘會再試一次，同樣的原因只記一次
      if (menuSyncError === store.menuSyncError) return;

      this.logger.error(
        `門市 ${organizationId} 的菜單沒送到 ${platform}，稍後重送`,
        error instanceof Error ? error.stack : menuSyncError,
      );
      await save({ menuSyncError });
    }
  }
}
