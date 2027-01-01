import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEmail,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumberString,
  IsObject,
  IsOptional,
  IsRFC3339,
  IsString,
  isObject,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidateNested,
  type ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { DINE_IN_MAX_TABLE_COUNT } from '../../common/constants/dine-in.js';
import { MAX_ORDER_ITEM_OPTIONS } from '../../common/constants/order-item.js';
import { IDEMPOTENCY_KEY_MAX_LENGTH } from '../../common/decorators/idempotency-key.decorator.js';
import { IsBusinessNumber } from '../../common/decorators/is-business-number.decorator.js';
import {
  servingTemperatureLevelEnum,
  sweetnessLevelEnum,
  type ServingTemperatureLevel,
  type SweetnessLevel,
} from '../../db/schema/enums.js';
import {
  orderModeEnum,
  CHECKOUT_PAYMENT_METHODS,
  type OrderMode,
  type CheckoutPaymentMethod,
} from '../../db/schema/orders.js';
import { trim } from '../../common/utils/trim.js';

@ValidatorConstraint({ name: 'isModifierSelections' })
class IsModifierSelections implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      isObject(value) &&
      Object.values(value).every(
        (modifierIds) =>
          Array.isArray(modifierIds) &&
          modifierIds.every((id) => typeof id === 'string'),
      )
    );
  }

  defaultMessage(): string {
    return 'modifiers 的每個值都必須是 modifierId 字串陣列';
  }
}

@ValidatorConstraint({ name: 'isWithoutItems' })
class IsWithoutItems implements ValidatorConstraintInterface {
  validate(value: unknown, { object }: ValidationArguments): boolean {
    return value !== true || (object as CreateOrderDto).items === undefined;
  }

  defaultMessage(): string {
    return '從共享點餐單送單時品項取自共享點餐單，不可另帶 items';
  }
}

export class CreateOrderCustomerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60, { message: i18nValidationMessage('validation.maxLength') })
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160, { message: i18nValidationMessage('validation.maxLength') })
  remark?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: i18nValidationMessage('validation.maxLength') })
  telephone?: string;
}

export const CARRIER_NUM_PATTERNS = {
  certificate: /^[A-Z]{2}\d{14}$/,
  mobile: /^\/[A-Z0-9+\-.]{7}$/,
} as const;

const isInvoiceType =
  (type: CreateOrderInvoiceDto['type']) =>
  (invoice: CreateOrderInvoiceDto): boolean =>
    invoice.type === type;

@ValidatorConstraint({ name: 'isCarrierNum' })
class IsCarrierNum implements ValidatorConstraintInterface {
  validate(value: unknown, { object }: ValidationArguments): boolean {
    const { carrierType } = object as CreateOrderInvoiceDto;
    return (
      !!carrierType &&
      typeof value === 'string' &&
      CARRIER_NUM_PATTERNS[carrierType].test(value)
    );
  }

  defaultMessage(args: ValidationArguments): string {
    const { carrierType } = args.object as CreateOrderInvoiceDto;
    return i18nValidationMessage(
      carrierType === 'certificate'
        ? 'validation.invoiceCertificate'
        : 'validation.invoiceMobileBarcode',
    )(args);
  }
}

export class CreateOrderInvoiceDto {
  @ApiProperty({ enum: ['personal', 'company', 'donate'] })
  @IsEnum(['personal', 'company', 'donate'])
  type: 'personal' | 'company' | 'donate';

  @ApiPropertyOptional({
    description: '僅個人發票使用；未帶則開紙本',
    enum: ['mobile', 'certificate'],
  })
  @ValidateIf(isInvoiceType('personal'))
  @IsOptional()
  @IsEnum(['mobile', 'certificate'])
  carrierType?: 'mobile' | 'certificate';

  @ApiPropertyOptional({
    description:
      '個人發票帶載具時必填：手機條碼為 / 加 7 碼，自然人憑證為 2 碼大寫英文加 14 碼數字',
  })
  @ValidateIf(
    (invoice: CreateOrderInvoiceDto) =>
      invoice.type === 'personal' &&
      typeof invoice.carrierType === 'string' &&
      Object.hasOwn(CARRIER_NUM_PATTERNS, invoice.carrierType),
  )
  @Validate(IsCarrierNum)
  carrierNum?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({
    description: '公司發票必填，8 碼數字且須通過統一編號檢查碼',
  })
  @ValidateIf(isInvoiceType('company'))
  @Transform(trim)
  @IsBusinessNumber()
  customerIdentifier?: string;

  @ApiPropertyOptional({ description: '公司發票必填', maxLength: 60 })
  @ValidateIf(isInvoiceType('company'))
  @Transform(trim)
  @IsString({ message: i18nValidationMessage('validation.isString') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.isNotEmpty') })
  @MaxLength(60, { message: i18nValidationMessage('validation.maxLength') })
  customerName?: string;

  @ApiPropertyOptional({ description: '公司發票必填', maxLength: 100 })
  @ValidateIf(isInvoiceType('company'))
  @Transform(trim)
  @IsString({ message: i18nValidationMessage('validation.isString') })
  @IsNotEmpty({ message: i18nValidationMessage('validation.isNotEmpty') })
  @MaxLength(100, { message: i18nValidationMessage('validation.maxLength') })
  customerAddr?: string;

  @ApiPropertyOptional({ description: '捐贈發票必填，3 至 7 碼數字' })
  @ValidateIf(isInvoiceType('donate'))
  @Matches(/^\d{3,7}$/, {
    message: i18nValidationMessage('validation.invoiceDonateCode'),
  })
  donateCode?: string;
}

export class CreateOrderItemAddOnDto {
  @ApiProperty()
  @IsString()
  menuItemId: string;

  @ApiPropertyOptional({
    description: '選自哪個套餐群組；加購時省略',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  comboGroupId?: string | null;

  @ApiProperty({
    additionalProperties: { items: { type: 'string' }, type: 'array' },
    description: 'modifierGroupId → modifierIds[]',
    type: 'object',
  })
  @IsObject()
  @Validate(IsModifierSelections)
  modifiers: Record<string, string[]>;

  @ApiPropertyOptional({
    description: '選擇的溫度細項；品項有冷熱供應時必填，否則省略',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(servingTemperatureLevelEnum.enumValues)
  servingTemperatureLevel?: ServingTemperatureLevel | null;

  @ApiPropertyOptional({
    description: '選擇的甜度；品項甜度可調時必填，其他情況忽略',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(sweetnessLevelEnum.enumValues)
  sweetnessLevel?: SweetnessLevel | null;
}

export class CreateOrderItemDto {
  @ApiProperty()
  @IsString()
  menuItemId: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  @Max(99)
  quantity: number;

  @ApiPropertyOptional({
    description:
      'quantity 裡要用預購券（寄杯、餐券）抵的份數，只抵品項本身的售價，客製與加購照收；登入會員才能用',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(99)
  prepaidQuantity?: number;

  @ApiProperty({
    additionalProperties: { items: { type: 'string' }, type: 'array' },
    description: 'modifierGroupId → modifierIds[]',
    type: 'object',
  })
  @IsObject()
  @Validate(IsModifierSelections)
  modifiers: Record<string, string[]>;

  @ApiProperty({ type: [CreateOrderItemAddOnDto] })
  @IsArray()
  @ArrayMaxSize(MAX_ORDER_ITEM_OPTIONS)
  @ArrayUnique(({ comboGroupId, menuItemId }: CreateOrderItemAddOnDto) =>
    JSON.stringify([comboGroupId ?? null, menuItemId]),
  )
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemAddOnDto)
  addOns: CreateOrderItemAddOnDto[];

  @ApiPropertyOptional({
    description: '選擇的溫度細項；品項有冷熱供應時必填，否則省略',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(servingTemperatureLevelEnum.enumValues)
  servingTemperatureLevel?: ServingTemperatureLevel | null;

  @ApiPropertyOptional({
    description: '選擇的甜度；品項甜度可調時必填，其他情況忽略',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(sweetnessLevelEnum.enumValues)
  sweetnessLevel?: SweetnessLevel | null;
}

export class CreateOrderDto {
  @ApiProperty({ enum: orderModeEnum.enumValues })
  @IsEnum(orderModeEnum.enumValues)
  mode: OrderMode;

  @ApiProperty({ type: CreateOrderCustomerDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => CreateOrderCustomerDto)
  customer: CreateOrderCustomerDto;

  @ApiProperty({ enum: CHECKOUT_PAYMENT_METHODS })
  @IsEnum(CHECKOUT_PAYMENT_METHODS)
  payment: CheckoutPaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64, { message: i18nValidationMessage('validation.maxLength') })
  discountCode?: string;

  @ApiPropertyOptional({
    description:
      '顧客確認時看到的應付金額；與目前算出的不同就拒絕下單（orderTotalChanged）。同一把 Idempotency-Key 重送時可以不同',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsNumberString()
  expectedTotal?: string;

  @ApiPropertyOptional({
    description:
      '上一次沒收到回應、之後改過購物車而換掉的 Idempotency-Key；那張訂單其實已成立就回 409 orderAlreadyPlaced，不再多下一張',
    maxLength: IDEMPOTENCY_KEY_MAX_LENGTH,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(IDEMPOTENCY_KEY_MAX_LENGTH)
  unconfirmedIdempotencyKey?: string;

  @ApiProperty({ type: CreateOrderInvoiceDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => CreateOrderInvoiceDto)
  invoice: CreateOrderInvoiceDto;

  @ApiPropertyOptional({
    description:
      '從呼叫者所在的共享點餐單送單：品項取自共享點餐單，呼叫者須持有有效的結帳鎖定',
  })
  @IsOptional()
  @IsBoolean()
  @Validate(IsWithoutItems)
  sharedCart?: boolean;

  @ApiPropertyOptional({
    description: '未帶 sharedCart 時必填；帶 sharedCart 時不可帶',
    type: [CreateOrderItemDto],
  })
  @ValidateIf((dto: CreateOrderDto) => dto.sharedCart !== true)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items?: CreateOrderItemDto[];

  @ApiPropertyOptional({
    description:
      '點餐平板核銷會員條碼取得的授權：以該會員的身分下單，只能用一次。只能在取得它的平板使用，items 與 mode 須與核銷時相同',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  memberGrantId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  partySize?: number;

  @ApiPropertyOptional({ example: '2026-08-31T09:15:00+08:00' })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  pickupTime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(DINE_IN_MAX_TABLE_COUNT)
  tableNumber?: number;
}
