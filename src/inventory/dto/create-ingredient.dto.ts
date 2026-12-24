import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsISO31661Alpha2,
  IsInt,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

import {
  BASE_UNIT_CODES,
  UNIT_FACTORS,
  type BaseUnitCode,
} from '../../common/constants/units.js';
import {
  IsLocalizedText,
  IsCompleteLocalizedText,
  MaxLocalizedTextLength,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  allergenEnum,
  type Allergen,
  type LocalizedText,
} from '../../db/schema/enums.js';
import type { UnitCode } from '../../db/schema/inventory.js';

export const PURCHASED_FIELDS = [
  'price',
  'eligibleQuantity',
  'eligibleQuantityUnitCode',
  'supplierId',
] as const;

export const LABEL_FIELDS = [
  'allergens',
  'animalOrigins',
  'containsEgg',
  'containsFivePungent',
  'containsMeat',
  'containsMilk',
  'geneticallyModified',
  'labelsConfirmed',
] as const;

export const IsCountryCodes = () =>
  applyDecorators(
    IsOptional(),
    IsArray(),
    ArrayNotEmpty(),
    ArrayUnique(),
    Matches(/^[A-Z]{2}$/, { each: true }),
    IsISO31661Alpha2({ each: true }),
  );

const countryCodes = (animal: string) =>
  ApiPropertyOptional({
    type: [String],
    example: ['US'],
    description: `含${animal}或其可食部位原料時的原產地，以屠宰地（國）為準；ISO 3166-1 alpha-2`,
  });

// https://www.fda.gov.tw/TC/newsContent.aspx?cid=3&id=26398
// https://www.mohw.gov.tw/cp-2704-24112-1.html
export class AnimalOriginsDto {
  @countryCodes('豬肉')
  @IsCountryCodes()
  pork?: string[];

  @countryCodes('牛肉')
  @IsCountryCodes()
  beef?: string[];
}

export class CreateIngredientDto {
  @ApiProperty({
    type: LocalizedTextDto,
    example: { 'zh-TW': '抹茶粉', en: 'Matcha Powder' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiPropertyOptional({ example: '森半宇治抹茶粉 PCT-2 茗（無糖）' })
  @IsOptional()
  @IsString()
  brand?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  image?: string | null;

  @ApiPropertyOptional({ description: '向哪一家採購' })
  @IsOptional()
  @IsString()
  supplierId?: string | null;

  @ApiProperty({ enum: BASE_UNIT_CODES, enumName: 'BaseUnitCode' })
  @IsIn(BASE_UNIT_CODES)
  unitCode: BaseUnitCode;

  @ApiPropertyOptional({ example: '100.000', description: '低於此量顯示警示' })
  @IsOptional()
  @Matches(/^\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  lowStockThreshold?: string | null;

  @ApiPropertyOptional({
    description:
      '自製半成品的來源食譜；設定後單價由食譜材料成本與產量推算，不能再帶 price、eligibleQuantity、eligibleQuantityUnitCode、supplierId',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  recipeId?: string | null;

  @ApiPropertyOptional({
    example: '950.00',
    description: '一個包裝的價錢；未帶 recipeId 時必填',
  })
  @ValidateIf((dto: CreateIngredientDto) => !dto.recipeId)
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  price?: string;

  @ApiPropertyOptional({
    example: '100.000',
    description: '一個包裝的量；未帶 recipeId 時必填',
  })
  @ValidateIf((dto: CreateIngredientDto) => !dto.recipeId)
  @Matches(/^(?!0+(\.0+)?$)\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  eligibleQuantity?: string;

  @ApiPropertyOptional({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    description:
      'eligibleQuantity 的單位，需與 unitCode 同維度；未帶 recipeId 時必填',
  })
  @ValidateIf((dto: CreateIngredientDto) => !dto.recipeId)
  @IsIn(Object.keys(UNIT_FACTORS))
  eligibleQuantityUnitCode?: UnitCode;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 3650,
    description:
      '進貨後的保存天數，收貨當天算第 1 天；進貨時據此推算批次到期日。帶 recipeId 時不能設定，改用來源食譜的 shelfLifeDays',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  shelfLifeDays?: number | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 3650,
    description:
      '開封後的保存天數，開封當天算第 1 天；開封時批次到期日改為開封推算日與原到期日較早者。帶 recipeId 時不能設定',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  openedShelfLifeDays?: number | null;

  @ApiPropertyOptional({
    example: '55.000',
    description:
      '每個約重（g），食譜據此顯示約略個數，不影響庫存與成本；與 pieceUnitText 同時有值或同時為 null，且 unitCode 要是 GRM',
  })
  @IsOptional()
  @Matches(/^(?!0+(\.0+)?$)\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  pieceWeight?: string | null;

  @ApiPropertyOptional({
    type: LocalizedTextDto,
    nullable: true,
    example: { 'zh-TW': '顆', en: 'eggs' },
    description: '約略個數的單位',
  })
  @IsOptional()
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @MaxLocalizedTextLength(20)
  pieceUnitText?: LocalizedText | null;

  @ApiPropertyOptional({ description: '採購連結' })
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  url?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;

  @ApiPropertyOptional({
    default: false,
    description:
      '不限量的食材不扣庫存、不發低庫存警示；成本照算。庫存與 lowStockThreshold 會保留，改回追蹤後沿用',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  unlimitedStock?: boolean;

  @ApiPropertyOptional({
    example: '500.000',
    description: '開帳數量；系統會一併寫入盤點帳本',
  })
  @IsOptional()
  @Matches(/^\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  inventoryLevel?: string | null;

  @ApiPropertyOptional({
    example: '公克',
    description: 'inventoryLevel 顯示用的單位；不參與 unitCode 的換算',
  })
  @IsOptional()
  @IsString()
  inventoryLevelUnitText?: string | null;

  @ApiPropertyOptional({
    description: 'inventoryLevel 寫入帳本時的異動原因；不會存到 ingredient',
  })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  transactionNote?: string | null;

  @ApiPropertyOptional({
    type: AnimalOriginsDto,
    nullable: true,
    description:
      '豬肉、牛肉原料的原產地，依包裝標示填寫；不含豬牛肉時為 null。帶 recipeId 時不能設定，改由來源食譜推算',
  })
  @IsOptional()
  @Type(() => AnimalOriginsDto)
  @ValidateNested()
  animalOrigins?: AnimalOriginsDto | null;

  @ApiPropertyOptional({
    default: false,
    description:
      '含基因改造原料，依包裝標示填寫。帶 recipeId 時不能設定，改由來源食譜推算',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  geneticallyModified?: boolean;

  @ApiPropertyOptional({
    enum: allergenEnum.enumValues,
    enumName: 'Allergen',
    isArray: true,
    default: [],
    description:
      '含有的過敏原，依包裝標示填寫。帶 recipeId 時不能設定，改由來源食譜推算',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayUnique()
  @IsEnum(allergenEnum.enumValues, { each: true })
  allergens?: Allergen[];

  @ApiPropertyOptional({
    default: false,
    description:
      '含肉類或海鮮（含魚露、動物膠等動物來源成分），判定是否為素食。帶 recipeId 時不能設定',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  containsMeat?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: '含蛋，判定素食類別。帶 recipeId 時不能設定',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  containsEgg?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: '含奶，判定素食類別。帶 recipeId 時不能設定',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  containsMilk?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      '含植物五辛（蔥、蒜、韭、蕎、興渠），判定素食類別。帶 recipeId 時不能設定',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  containsFivePungent?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      '已依包裝或供應商標示核對完標示欄位；都不含的原料（例如水、鹽）也要確認，用到它的品項才會標示素食類別。帶 recipeId 時不能設定',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  labelsConfirmed?: boolean;
}

export class UpdateIngredientDto extends PartialType(CreateIngredientDto, {
  skipNullProperties: false,
}) {}
