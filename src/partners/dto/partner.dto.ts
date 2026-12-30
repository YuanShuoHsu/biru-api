import { Transform } from 'class-transformer';
import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import {
  type PartnerPayeeType,
  partnerPayeeTypeEnum,
} from '../../db/schema/partners.js';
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

  @ApiPropertyOptional({
    description:
      '受款人身分，決定付款時的扣繳；公司行號由對方開發票，不扣繳。預設 residentIndividual',
    enum: partnerPayeeTypeEnum.enumValues,
    enumName: 'PartnerPayeeType',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(partnerPayeeTypeEnum.enumValues)
  payeeType?: PartnerPayeeType;

  @ApiPropertyOptional({
    description: '免扣二代健保補充保險費；預設 false',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isHealthSupplementExempt?: boolean;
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
]) {
  @ApiPropertyOptional({
    description:
      '招待券：限用一次、不算分潤，折抵的金額自動開立視為銷售的發票。建立後不能改；預設 false',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isTreat?: boolean;
}

export class UpdatePartnerCodeDto extends PartialType(
  OmitType(CreatePartnerCodeDto, ['isTreat']),
  { skipNullProperties: false },
) {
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
  @ApiProperty({ description: '招待券' }) isTreat: boolean;
}

class PartnerPlanDto extends PickType(PartnerCommissionPlanDto, [
  'id',
  'name',
  'commissionType',
  'commissionValue',
  'currency',
  'newCustomerCommissionValue',
]) {}

export class PartnerDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String }) contact: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({
    enum: partnerPayeeTypeEnum.enumValues,
    enumName: 'PartnerPayeeType',
  })
  payeeType: PartnerPayeeType;
  @ApiProperty() isHealthSupplementExempt: boolean;
  @ApiProperty({
    description: '成效頁連結的產生時間；null = 沒有連結',
    nullable: true,
    type: Date,
  })
  resultsTokenCreatedAt: Date | null;
  @ApiProperty({ type: PartnerPlanDto }) commissionPlan: PartnerPlanDto;
  @ApiProperty({
    description: '合作碼，新的在前；id 就是優惠券 id',
    type: [PartnerCodeDto],
  })
  codes: PartnerCodeDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class PartnerResultsLinkDto {
  @ApiProperty({ description: '成效頁連結的祕密值，只在產生時回傳這一次' })
  token: string;
}
