import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsRFC3339,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  IsNotEmpty,
  ValidateIf,
} from 'class-validator';
import { CURRENCY_REGEX } from '../../common/utils/currency.js';
import {
  couponDiscountTypeEnum,
  couponIssueTriggerEnum,
  couponScopeEnum,
  type CouponDiscountType,
  type CouponIssueTrigger,
  type CouponScope,
} from '../../db/schema/coupons.js';
import { trim } from '../../common/utils/trim.js';

export class CreateCouponDto {
  @ApiPropertyOptional({
    description: '適用門市；null = 全部門市通用，發行店永遠視為適用',
    nullable: true,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  applicableOrganizationIds?: string[] | null;

  @ApiProperty()
  @IsString()
  @MaxLength(64)
  @Transform(trim)
  @IsNotEmpty()
  code: string;

  @ApiPropertyOptional({
    deprecated: true,
    description: '已不採用：幣別一律由後端依適用門市決定，送來的值會被忽略',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(CURRENCY_REGEX)
  discountCurrency?: string;

  @ApiProperty({
    enum: couponDiscountTypeEnum.enumValues,
    enumName: 'CouponDiscountType',
  })
  @IsEnum(couponDiscountTypeEnum.enumValues)
  discountType: CouponDiscountType;

  @ApiProperty({
    description: 'fixed: 折抵金額；percentage: 折扣百分比（0 < value ≤ 100）',
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  discountValue: number;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: '會員可於門市頁領取進錢包' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isClaimable?: boolean;

  @ApiPropertyOptional({ description: '結帳頁對所有人（含訪客）顯示' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  isPublic?: boolean;

  @ApiPropertyOptional({ description: 'issueTrigger=spend 的單筆滿額門檻' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  issueMinSpend?: number;

  @ApiPropertyOptional({
    enum: couponIssueTriggerEnum.enumValues,
    enumName: 'CouponIssueTrigger',
    // description 放在具名 schema 上；留在屬性層會讓 openapi-typescript
    // 把 $ref 展開成 inline union,前端就拿不到共用的 enum 常數
    enumSchema: {
      description:
        '自動發放觸發：signup 註冊禮／birthday 生日月／spend 單筆滿額／ownCup 用寄杯與餐券時自備杯、memberTier 會員等級禮（這兩種由系統建立，不能自訂）、partner 合作對象的合作碼（在合作對象底下建立）',
    },
    nullable: true,
  })
  @IsOptional()
  @IsEnum(couponIssueTriggerEnum.enumValues)
  issueTrigger?: CouponIssueTrigger | null;

  @ApiPropertyOptional({
    description:
      '品項範圍每筆訂單最多折幾份，依單價由高到低取；null = 不限。訂單範圍一律不限',
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9999)
  maxDiscountedQuantity?: number | null;

  @ApiPropertyOptional({
    description: '指定的目錄品項 id；單店獨家的品項只能用在只適用該門市的券',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  menuItemIds?: string[];

  @ApiPropertyOptional({
    description:
      '指定的目錄分類 id，含下層分類；單店獨家的分類只能用在只適用該門市的券',
    type: [String],
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  menuSectionIds?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999.99)
  minSubtotal?: number | null;

  @ApiPropertyOptional({
    description:
      '限會員第一次消費使用；每人只能享一次新客優惠。貓罐頭兌換券與滿額券一律為 false',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  newCustomerOnly?: boolean;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(9999)
  perUserLimit?: number | null;

  @ApiPropertyOptional({
    description: '兌換所需貓罐頭數量；null = 不可用貓罐頭兌換',
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  pointsCost?: number | null;

  @ApiPropertyOptional({
    description:
      '品項範圍：訂單裡沒被這張券折到的份中，至少要有一份屬於這些分類（含子分類）才適用；null = 不限',
    nullable: true,
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  requiredMenuSectionIds?: string[] | null;

  @ApiPropertyOptional({
    enum: couponScopeEnum.enumValues,
    enumName: 'CouponScope',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(couponScopeEnum.enumValues)
  scope?: CouponScope;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000000)
  totalLimit?: number | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  validFrom?: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  validThrough?: string | null;
}

export class UpdateCouponDto extends PartialType(CreateCouponDto, {
  skipNullProperties: false,
}) {}
