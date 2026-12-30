import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { and, eq, ne } from 'drizzle-orm';

import { currentI18n } from '../common/utils/i18n-literal-args.js';
import { organizationNotFoundError } from '../common/utils/organizations.js';
import {
  type DeliveryPlatform,
  deliveryPlatformStore,
} from '../db/schema/delivery-platforms.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import { DeliveryPlatformsService } from './delivery-platforms.service.js';
import type {
  DeliveryPlatformStoreDto,
  UpdateDeliveryPlatformStoreDto,
} from './dto/delivery-platform-stores.dto.js';

const storeAlreadyBoundError = () =>
  new ConflictException({
    error: 'Conflict',
    code: 'deliveryPlatformStoreAlreadyBound',
    message:
      currentI18n()?.t('common.exceptions.deliveryPlatformStoreAlreadyBound') ??
      'deliveryPlatformStoreAlreadyBound',
  });

@Injectable()
export class DeliveryPlatformStoresService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly deliveryPlatformsService: DeliveryPlatformsService,
  ) {}

  // 沒設金鑰的平台不列出，後台就不顯示
  async list(organizationId: string): Promise<DeliveryPlatformStoreDto[]> {
    await this.assertOrganization(organizationId);

    const platforms = this.deliveryPlatformsService.availablePlatforms();
    const stores = platforms.length
      ? await this.db
          .select()
          .from(deliveryPlatformStore)
          .where(eq(deliveryPlatformStore.organizationId, organizationId))
      : [];

    return platforms.map((platform) => {
      const found = stores.find((store) => store.platform === platform);

      return {
        externalStoreId: found?.externalStoreId ?? null,
        isEnabled: found?.isEnabled ?? false,
        platform,
      };
    });
  }

  async update(
    organizationId: string,
    platform: DeliveryPlatform,
    { externalStoreId, isEnabled }: UpdateDeliveryPlatformStoreDto,
  ): Promise<DeliveryPlatformStoreDto[]> {
    if (!this.deliveryPlatformsService.availablePlatforms().includes(platform))
      throw new NotFoundException();
    await this.assertOrganization(organizationId);

    const [bound] = await this.db
      .select({ organizationId: deliveryPlatformStore.organizationId })
      .from(deliveryPlatformStore)
      .where(
        and(
          eq(deliveryPlatformStore.platform, platform),
          eq(deliveryPlatformStore.externalStoreId, externalStoreId),
          ne(deliveryPlatformStore.organizationId, organizationId),
        ),
      );
    if (bound) throw storeAlreadyBoundError();

    await this.db
      .insert(deliveryPlatformStore)
      .values({ externalStoreId, isEnabled, organizationId, platform })
      .onConflictDoUpdate({
        target: [
          deliveryPlatformStore.organizationId,
          deliveryPlatformStore.platform,
        ],
        set: { externalStoreId, isEnabled },
      });

    return this.list(organizationId);
  }

  private async assertOrganization(organizationId: string): Promise<void> {
    const found = await this.db.query.organization.findFirst({
      where: eq(organization.id, organizationId),
      columns: { id: true },
    });
    if (!found) throw organizationNotFoundError();
  }
}
