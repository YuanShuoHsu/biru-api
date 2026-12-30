import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';
import {
  POINT_SETTING_ID,
  pointSetting,
  type PointSetting,
} from '../db/schema/points.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import {
  BRAND_CURRENCY,
  BRAND_CURRENCY_RULES,
} from '../common/constants/currency-rules.js';

import { notFoundError } from './point-errors.js';
import type {
  PointSettingResponseDto,
  PublicPointSettingResponseDto,
} from './dto/point-setting-response.dto.js';
import type { UpdatePointSettingDto } from './dto/update-point-setting.dto.js';

const PUBLIC_POINT_SETTING: PublicPointSettingResponseDto = {
  amountPerPoint: BRAND_CURRENCY_RULES.amountPerPoint,
  currency: BRAND_CURRENCY,
};

const toNumeric = (value: number | null | undefined) =>
  value === undefined ? undefined : value === null ? null : value.toFixed(2);

const toResponse = ({
  accountingValuePerPoint,
  id,
  updatedAt,
}: PointSetting): PointSettingResponseDto => ({
  ...PUBLIC_POINT_SETTING,
  accountingValuePerPoint,
  id,
  updatedAt,
});

@Injectable()
export class PointSettingsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async get(): Promise<PointSetting> {
    const found = await this.db.query.pointSetting.findFirst();
    if (!found) throw notFoundError('settingNotFound');

    return found;
  }

  async getResponse(): Promise<PointSettingResponseDto> {
    return toResponse(await this.get());
  }

  getPublic(): PublicPointSettingResponseDto {
    return PUBLIC_POINT_SETTING;
  }

  async update(dto: UpdatePointSettingDto): Promise<PointSettingResponseDto> {
    const [updated] = await this.db
      .update(pointSetting)
      .set({
        accountingValuePerPoint: toNumeric(dto.accountingValuePerPoint),
        updatedAt: new Date(),
      })
      .where(eq(pointSetting.id, POINT_SETTING_ID))
      .returning();
    if (!updated) throw notFoundError('settingNotFound');

    return toResponse(updated);
  }
}
