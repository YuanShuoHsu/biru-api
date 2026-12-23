import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { IngredientResponseDto } from './ingredient-response.dto.js';

export class SupplierIngredientResponseDto extends PickType(
  IngredientResponseDto,
  [
    'id',
    'name',
    'unitCode',
    'inventoryLevel',
    'unlimitedStock',
    'inventoryLevelUnitText',
    'packageQuantity',
    'packageUnitCode',
    'packageBaseQuantity',
    'price',
    'priceCurrency',
  ] as const,
) {}

export class SupplierResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional() telephone: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) email: string | null;
  @ApiPropertyOptional({
    description: '叫貨到送達的天數',
    nullable: true,
    type: Number,
  })
  leadDays: number | null;
  @ApiProperty({ description: '這家開立統一發票給本店' })
  uniformInvoice: boolean;
  @ApiPropertyOptional() url: string | null;
  @ApiPropertyOptional() note: string | null;
  @ApiProperty({
    isArray: true,
    type: SupplierIngredientResponseDto,
    description: '由這家供應的食材',
  })
  ingredients: SupplierIngredientResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class SupplierListResponseDto {
  @ApiProperty({ type: [SupplierResponseDto] }) data: SupplierResponseDto[];
  @ApiProperty() total: number;
}
