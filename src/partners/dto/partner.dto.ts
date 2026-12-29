import { Transform } from 'class-transformer';
import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';
import { CouponResponseDto } from '../../coupons/dto/coupon-response.dto.js';
import { CreateCouponDto } from '../../coupons/dto/create-coupon.dto.js';

import { PartnerCommissionPlanDto } from './partner-commission-plan.dto.js';

export class CreatePartnerDto {
  @ApiProperty()
  @IsString()
  @MaxLength(100)
  @Transform(trim)
  @IsNotEmpty()
  name: string;

  @ApiProperty({ description: '分潤方案；改方案只影響之後的訂單' })
  @IsString()
  @IsNotEmpty()
  commissionPlanId: string;

  @ApiPropertyOptional({
    description: '聯絡方式',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(trim)
  contact?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Transform(trim)
  note?: string | null;
}

export class UpdatePartnerDto extends PartialType(CreatePartnerDto, {
  skipNullProperties: false,
}) {}

export class CreatePartnerCodeDto extends PickType(CreateCouponDto, [
  'applicableOrganizationIds',
  'code',
  'discountType',
  'discountValue',
  'maxDiscountedQuantity',
  'menuItemIds',
  'menuSectionIds',
  'minSubtotal',
  'newCustomerOnly',
  'requiredMenuSectionIds',
  'scope',
  'totalLimit',
  'validFrom',
  'validThrough',
]) {}

export class UpdatePartnerCodeDto extends PartialType(CreatePartnerCodeDto, {
  skipNullProperties: false,
}) {
  @ApiPropertyOptional({
    description: '停用後不能再輸入或領取；已領進帳號的券到期前仍可用',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isDisabled?: boolean;
}

export class PartnerCodeDto extends CouponResponseDto {
  @ApiProperty({
    description: '停用時間；null = 使用中',
    nullable: true,
    type: Date,
  })
  disabledAt: Date | null;
}

class PartnerPlanDto extends PickType(PartnerCommissionPlanDto, [
  'id',
  'name',
  'commissionType',
  'commissionValue',
  'newCustomerCommissionValue',
]) {}

export class PartnerDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) contact: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ type: PartnerPlanDto }) commissionPlan: PartnerPlanDto;
  @ApiProperty({
    description: '合作碼，新的在前；id 就是優惠券 id',
    type: [PartnerCodeDto],
  })
  codes: PartnerCodeDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}
