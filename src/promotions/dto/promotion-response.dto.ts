import { ApiProperty } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  couponDiscountTypeEnum,
  type CouponDiscountType,
} from '../../db/schema/coupons.js';
import type { LocalizedText } from '../../db/schema/enums.js';

class PromotionTargetDto {
  @ApiProperty() id: string;
  @ApiProperty({
    description: '目錄上已刪除時為 null',
    nullable: true,
    type: LocalizedTextDto,
  })
  name: LocalizedText | null;
}

export class PromotionResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty({
    enum: couponDiscountTypeEnum.enumValues,
    enumName: 'CouponDiscountType',
  })
  discountType: CouponDiscountType;
  @ApiProperty() discountValue: string;
  @ApiProperty({ description: '定額折抵的幣別', example: 'TWD' })
  discountCurrency: string;
  @ApiProperty({ description: '只有登入的會員才套用' })
  isMemberOnly: boolean;
  @ApiProperty({
    description: 'null = 全部門市',
    nullable: true,
    type: [String],
  })
  applicableOrganizationIds: string[] | null;
  @ApiProperty({ type: [PromotionTargetDto] })
  catalogItems: PromotionTargetDto[];
  @ApiProperty({
    description: '含下層分類',
    type: [PromotionTargetDto],
  })
  catalogSections: PromotionTargetDto[];
  @ApiProperty({
    description: '每週重複的時段；null = 不限時段',
    nullable: true,
    type: String,
  })
  availableHours: string | null;
  @ApiProperty({ nullable: true, type: Date }) validFrom: Date | null;
  @ApiProperty({ nullable: true, type: Date }) validThrough: Date | null;
  @ApiProperty() isActive: boolean;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class PromotionListResponseDto {
  @ApiProperty({ type: [PromotionResponseDto] })
  data: PromotionResponseDto[];
  @ApiProperty() total: number;
}
