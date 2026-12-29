import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsISO8601,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsRFC3339,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

class CreateInventoryReceiptItemDto {
  @ApiProperty()
  @IsString()
  ingredientId: string;

  @ApiPropertyOptional({
    example: '2',
    description:
      '到貨的包裝數，依食材的包裝規格換算成庫存數量；與 quantity 擇一，沒有包裝規格的食材只能填 quantity',
  })
  @IsOptional()
  @Matches(/^(?=.*[1-9])\d{1,6}(\.\d{1,3})?$/)
  @IsNumberString()
  packages?: string;

  @ApiPropertyOptional({
    example: '2000.000',
    description: '到貨的數量，單位為食材的 unitCode；與 packages 擇一',
  })
  @IsOptional()
  @Matches(/^(?=.*[1-9])\d{1,9}(\.\d{1,3})?$/)
  @IsNumberString()
  quantity?: string;

  @ApiPropertyOptional({
    example: '950.00',
    description:
      '到貨的包裝價錢與食材報價不同時填寫：同時把它存成食材報價，這次進貨的成本也依它計算；需要 inventory 的 update 權限；食材須有包裝規格，且食材的供應商須與進貨單的供應商相同',
  })
  @IsOptional()
  @Matches(/^\d{1,8}(\.\d{1,2})?$/)
  @IsNumberString()
  price?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description:
      '這批的到期日（YYYY-MM-DD，台灣日期），依包裝標示填寫；省略時由食材的 shelfLifeDays 從收貨日推算，兩者皆無則不記到期日',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  expiresOn?: string;

  @ApiPropertyOptional({
    example: 'L20261229A',
    description: '供應商批號，依包裝標示填寫；包裝沒有標示時省略',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(100)
  supplierLotNumber?: string | null;
}

export class CreateInventoryReceiptDto {
  @ApiPropertyOptional({ description: '省略表示不指定供應商' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  supplierId?: string;

  @ApiPropertyOptional({
    description:
      '對照的採購單；必須是已送出或部分到貨的採購單，供應商省略時取採購單的供應商',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  purchaseOrderId?: string;

  @ApiPropertyOptional({ description: '到貨時間，省略則為送出當下' })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  receivedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;

  @ApiProperty({ type: [CreateInventoryReceiptItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ArrayUnique((item: CreateInventoryReceiptItemDto) => item.ingredientId)
  @ValidateNested({ each: true })
  @Type(() => CreateInventoryReceiptItemDto)
  items: CreateInventoryReceiptItemDto[];
}
