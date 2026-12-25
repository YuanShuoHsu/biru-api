import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import {
  allergenEnum,
  type Allergen,
  type LocalizedText,
} from '../../db/schema/enums.js';
import type { UnitCode } from '../../db/schema/inventory.js';

import { AnimalOriginsDto } from './create-ingredient.dto.js';

export class IngredientResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiPropertyOptional() brand: string | null;
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
  @ApiPropertyOptional({ description: '無 purchasing 權限時不回傳' })
  supplierId?: string | null;
  @ApiPropertyOptional({ description: '無 purchasing 權限時不回傳' })
  supplierName?: string | null;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty() inventoryLevel: string;
  @ApiProperty() unlimitedStock: boolean;
  @ApiPropertyOptional({
    description: 'inventoryLevel 顯示用的單位；不參與 unitCode 的換算',
  })
  inventoryLevelUnitText: string | null;
  @ApiPropertyOptional() lowStockThreshold: string | null;
  @ApiPropertyOptional({ description: '進貨後的保存天數，收貨當天算第 1 天' })
  shelfLifeDays: number | null;
  @ApiPropertyOptional({ description: '開封後的保存天數，開封當天算第 1 天' })
  openedShelfLifeDays: number | null;
  @ApiPropertyOptional({ description: '每個約重（g）' })
  pieceWeight: string | null;
  @ApiPropertyOptional({
    type: LocalizedTextDto,
    nullable: true,
    description: '約略個數的單位',
  })
  pieceUnitText: LocalizedText | null;
  @ApiPropertyOptional({
    description: '一個包裝的價錢；無 purchasing 權限時不回傳',
  })
  price?: string | null;
  @ApiProperty() priceCurrency: string;
  @ApiPropertyOptional() eligibleQuantity: string | null;
  @ApiPropertyOptional({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    description: 'eligibleQuantity 的單位',
  })
  eligibleQuantityUnitCode: UnitCode | null;
  @ApiPropertyOptional({ description: '採購連結；無 purchasing 權限時不回傳' })
  url?: string | null;
  @ApiPropertyOptional() note: string | null;
  @ApiPropertyOptional({ description: '自製半成品的來源食譜' })
  recipeId: string | null;
  @ApiPropertyOptional({ type: LocalizedTextDto, nullable: true })
  recipeName: LocalizedText | null;
  @ApiPropertyOptional({
    type: AnimalOriginsDto,
    nullable: true,
    description: '豬肉、牛肉原料的原產地；自製半成品恆為 null',
  })
  animalOrigins: AnimalOriginsDto | null;
  @ApiProperty() geneticallyModified: boolean;
  @ApiProperty({
    enum: allergenEnum.enumValues,
    enumName: 'Allergen',
    isArray: true,
  })
  allergens: Allergen[];
  @ApiProperty() containsMeat: boolean;
  @ApiProperty() containsEgg: boolean;
  @ApiProperty() containsMilk: boolean;
  @ApiProperty() containsFivePungent: boolean;
  @ApiProperty({
    description: '已核對完標示欄位；自製半成品恆為 false',
  })
  labelsConfirmed: boolean;
  @ApiProperty({
    description: '還沒確認標示；自製半成品由來源食譜推算，恆為 false',
  })
  labelsMissing: boolean;
  @ApiPropertyOptional({ description: '每基準單位價格' })
  unitPrice?: number | null;
  @ApiPropertyOptional({ description: '包裝量，與 eligibleQuantity 相同' })
  packageQuantity: string | null;
  @ApiPropertyOptional({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    description: 'packageQuantity 的單位',
  })
  packageUnitCode: UnitCode | null;
  @ApiPropertyOptional({ description: '一個包裝換算為基準單位的量' })
  packageBaseQuantity: number | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class IngredientListResponseDto {
  @ApiProperty({ type: [IngredientResponseDto] }) data: IngredientResponseDto[];
  @ApiProperty() total: number;
}
