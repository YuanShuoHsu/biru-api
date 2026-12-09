import { Transform, Type } from 'class-transformer';
import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import {
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { trim } from '../../common/utils/trim.js';
import { MAINTENANCE_REMINDER_DAYS } from '../maintenance-due.js';

export class CreateEquipmentDto {
  @ApiProperty({ example: '義式咖啡機' })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(100)
  brand?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(100)
  model?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: '2026-01-31' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  purchasedOn?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;
}

export class UpdateEquipmentDto extends PartialType(CreateEquipmentDto, {
  skipNullProperties: false,
}) {}

export class CreateEquipmentMaintenanceTaskDto {
  @ApiProperty({ example: '清洗沖煮頭' })
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(50)
  name: string;

  @ApiProperty({ description: '每隔幾天保養一次' })
  @IsInt()
  @Min(1)
  @Max(3650)
  intervalDays: number;
}

export class UpdateEquipmentMaintenanceTaskDto extends PartialType(
  CreateEquipmentMaintenanceTaskDto,
  { skipNullProperties: false },
) {}

export class EquipmentQueryDto extends PickType(PaginationQueryDto, [
  'limit',
  'offset',
] as const) {}

export class EquipmentMaintenanceDueQueryDto {
  @ApiPropertyOptional({
    description:
      '列出到台灣時間今天之後第幾天結束前到期的保養項目（含已逾期），0 為今天',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  withinDays?: number = MAINTENANCE_REMINDER_DAYS;
}

export class EquipmentMaintenanceTaskResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() equipmentId: string;
  @ApiProperty() name: string;
  @ApiProperty() intervalDays: number;
  @ApiProperty() sortOrder: number;
  @ApiProperty({ nullable: true, type: Date })
  lastPerformedAt: Date | null;
  @ApiProperty() dueAt: Date;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class EquipmentMaintenanceDueResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() equipmentId: string;
  @ApiProperty() equipmentName: string;
  @ApiProperty() name: string;
  @ApiProperty() intervalDays: number;
  @ApiProperty({ nullable: true, type: Date })
  lastPerformedAt: Date | null;
  @ApiProperty() dueAt: Date;
  @ApiProperty() overdue: boolean;
}

export class EquipmentResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() organizationId: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional({ nullable: true, type: String }) brand: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) model: string | null;
  @ApiPropertyOptional({ nullable: true, type: String })
  purchasedOn: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ type: [EquipmentMaintenanceTaskResponseDto] })
  tasks: EquipmentMaintenanceTaskResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class EquipmentListResponseDto {
  @ApiProperty({ type: [EquipmentResponseDto] }) data: EquipmentResponseDto[];
  @ApiProperty() total: number;
}
