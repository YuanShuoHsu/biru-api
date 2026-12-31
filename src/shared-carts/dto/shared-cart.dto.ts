import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

import { trim } from '../../common/utils/trim.js';
import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';
import {
  sharedCartAvatarEnum,
  type SharedCartAvatar,
} from '../../db/schema/shared-carts.js';
import { CreateOrderItemDto } from '../../orders/dto/create-order.dto.js';

export const SHARED_CART_NICKNAME_MAX_LENGTH = 20;
export const SHARED_CART_MAX_ITEMS = 50;

export const UNPRINTABLE =
  '\\p{Cc}\\p{Co}\\p{Cn}\\p{Cs}\\u200B\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069';

export const UNPRINTABLE_CHARACTERS = new RegExp(`[${UNPRINTABLE}]`, 'gu');

export class SharedCartProfileDto {
  @ApiPropertyOptional({
    description:
      '未帶時：登入會員為 member，其他人隨機動物；member 只限登入會員',
    enum: sharedCartAvatarEnum.enumValues,
    enumName: 'SharedCartAvatar',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(sharedCartAvatarEnum.enumValues)
  avatar?: SharedCartAvatar;

  @ApiPropertyOptional({
    description:
      'null 為「匿名＋動物」，同一張單內重複時加上編號。未帶時：修改則維持不變；發起或加入時，登入且名稱審核通過（nameModerationStatus 為 passed）的會員為會員名字，其他人同 null',
    maxLength: SHARED_CART_NICKNAME_MAX_LENGTH,
    nullable: true,
    type: String,
  })
  @IsOptional()
  @Transform(trim)
  @IsString({ message: i18nValidationMessage('validation.isString') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.isNotEmpty') })
  @MaxLength(SHARED_CART_NICKNAME_MAX_LENGTH, {
    message: i18nValidationMessage('validation.maxLength'),
  })
  @Matches(new RegExp(`^[^${UNPRINTABLE}]*$`, 'u'), {
    message: i18nValidationMessage('validation.printableText'),
  })
  nickname?: string | null;
}

export class CreateSharedCartDto extends SharedCartProfileDto {
  @ApiProperty({ enum: orderModeEnum.enumValues })
  @IsEnum(orderModeEnum.enumValues)
  mode: OrderMode;
}

export class JoinSharedCartDto extends CreateSharedCartDto {
  @ApiProperty({ example: '0123' })
  @Matches(/^\d{4}$/)
  code: string;
}

// 預購券是下單者自己的，共享點餐單的品項由不同人結帳，先不支援
export class SharedCartItemDto extends OmitType(CreateOrderItemDto, [
  'prepaidQuantity',
] as const) {}

export class AddSharedCartItemsDto {
  @ApiProperty({
    description: `可一次加入多筆（例如帶入自己的購物車）；整張單最多 ${SHARED_CART_MAX_ITEMS} 筆`,
    type: [SharedCartItemDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SHARED_CART_MAX_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => SharedCartItemDto)
  items: SharedCartItemDto[];

  @ApiPropertyOptional({
    description:
      '帶入自己的購物車時為 true：每位參與者只會成功一次，已帶入過回 409 sharedCartAlreadyCarriedOver',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  carryOver?: boolean;
}
