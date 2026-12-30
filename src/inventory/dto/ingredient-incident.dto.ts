import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { trim } from '../../common/utils/trim.js';
import type { LocalizedText } from '../../db/schema/enums.js';

export class IngredientIncidentQueryDto extends PickType(PaginationQueryDto, [
  'limit',
  'offset',
]) {
  @ApiPropertyOptional({ description: '只列出這個批次的處理紀錄' })
  @IsOptional()
  @IsString()
  lotId?: string;
}

export class CreateIngredientIncidentDto {
  @ApiPropertyOptional({
    description: '有問題的批次；和 orderId 至少要有一個',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  lotId?: string | null;

  @ApiPropertyOptional({
    description: '客人反映的訂單；和 lotId 至少要有一個',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  orderId?: string | null;

  @ApiProperty({ description: '追查原因，自由填寫' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;

  @ApiProperty({ format: 'date-time' })
  @Type(() => Date)
  @IsDate()
  discoveredAt: Date;
}

export class UpdateIngredientIncidentDto {
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @ValidateIf((_, value) => value !== undefined)
  @Type(() => Date)
  @IsDate()
  discoveredAt?: Date;

  @ApiPropertyOptional({ description: '處理方式；結案前必填' })
  @ValidateIf((_, value) => value !== undefined)
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  action?: string;

  @ApiPropertyOptional({ description: 'true 結案，false 重新開啟' })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  resolved?: boolean;
}

export class IngredientIncidentResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ nullable: true, type: String }) lotId: string | null;
  @ApiProperty({
    description: '建立當時的食材名稱，食材刪除後仍保留',
    nullable: true,
    type: LocalizedTextDto,
  })
  ingredientName: LocalizedText | null;
  @ApiProperty({ nullable: true, type: String }) ingredientId: string | null;
  @ApiProperty({ nullable: true, type: String })
  supplierLotNumber: string | null;
  @ApiProperty({ nullable: true, type: String }) orderId: string | null;
  @ApiProperty({ nullable: true, type: String })
  confirmationNumber: string | null;
  @ApiProperty() reason: string;
  @ApiProperty() discoveredAt: Date;
  @ApiProperty({ nullable: true, type: String }) action: string | null;
  @ApiProperty({ nullable: true, type: Date }) resolvedAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) resolvedByName: string | null;
  @ApiProperty({ nullable: true, type: String }) resolvedByEmail: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByName: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByEmail: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class IngredientIncidentListResponseDto {
  @ApiProperty({ type: [IngredientIncidentResponseDto] })
  data: IngredientIncidentResponseDto[];
  @ApiProperty() total: number;
}
