import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import type { UnitCode } from '../../db/schema/inventory.js';

export class ApproximatePiecesDto {
  @ApiProperty() count: number;
  @ApiProperty({ type: LocalizedTextDto }) unitText: LocalizedText;
}

export class RecipeIngredientResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() recipeId: string;
  @ApiProperty() ingredientId: string;
  @ApiProperty({ type: LocalizedTextDto }) ingredientName: LocalizedText;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty() requiredQuantity: string;
  @ApiProperty({
    type: ApproximatePiecesDto,
    nullable: true,
    description: '用量約等於幾個；食材沒設定每個約重時為 null',
  })
  approximatePieces: ApproximatePiecesDto | null;
  @ApiPropertyOptional({ description: '無 purchasing 權限時不回傳' })
  unitPrice?: number | null;
  @ApiPropertyOptional({
    description: '用量 × 單價；無 purchasing 權限時不回傳',
  })
  cost?: number | null;
  @ApiProperty() sortOrder: number;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class RecipeResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiPropertyOptional() menuItemId: string | null;
  @ApiPropertyOptional({ type: LocalizedTextDto, nullable: true })
  menuItemName: LocalizedText | null;
  @ApiPropertyOptional({ description: '對應的目錄選項 id' })
  modifierId: string | null;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty() recipeYield: number;
  @ApiPropertyOptional() recipeYieldQuantity: string | null;
  @ApiPropertyOptional({
    enum: Object.keys(UNIT_FACTORS),
    enumName: 'UnitCode',
    description: 'recipeYieldQuantity 的單位',
  })
  recipeYieldUnitCode: UnitCode | null;
  @ApiPropertyOptional({
    description: '做好後的保存天數，製作當天算第 1 天',
  })
  shelfLifeDays: number | null;
  @ApiPropertyOptional({ type: [LocalizedTextDto], nullable: true })
  recipeInstructions: LocalizedText[] | null;
  @ApiPropertyOptional({
    description:
      '全部材料成本合計；任一材料缺單價時為 null，無 purchasing 權限時不回傳',
  })
  cost?: number | null;
  @ApiPropertyOptional({ description: '對應品項售價' }) price: number | null;
  @ApiPropertyOptional({ isArray: true, type: RecipeIngredientResponseDto })
  recipeIngredients?: RecipeIngredientResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class MenuItemRecipeDetailResponseDto {
  @ApiProperty({ nullable: true, type: RecipeResponseDto })
  recipe: RecipeResponseDto | null;
}

export class RecipeRatioTextResponseDto {
  @ApiProperty({ example: '6 吋巴斯克\n奶油乳酪 300g：全蛋 160g（約 3 顆）' })
  text: string;
}

export class RecipeIngredientListResponseDto {
  @ApiProperty({ type: [RecipeIngredientResponseDto] })
  data: RecipeIngredientResponseDto[];
  @ApiProperty() total: number;
}

export class RecipeListResponseDto {
  @ApiProperty({ type: [RecipeResponseDto] }) data: RecipeResponseDto[];
  @ApiProperty() total: number;
}
