import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsISO8601,
  IsOptional,
  IsRFC3339,
  IsString,
  MaxLength,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class CreateEquipmentMaintenanceLogDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: '完成時間，不可晚於現在；未填為現在',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  performedAt?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string | null;
}

export class EquipmentMaintenanceLogResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() taskId: string;
  @ApiProperty() performedAt: Date;
  @ApiPropertyOptional({ nullable: true, type: String })
  performedBy: string | null;
  @ApiProperty({ nullable: true, type: String })
  performedByName: string | null;
  @ApiProperty({ nullable: true, type: String })
  performedByEmail: string | null;
  @ApiPropertyOptional({ nullable: true, type: String }) note: string | null;
  @ApiProperty() createdAt: Date;
}

export class EquipmentMaintenanceLogListResponseDto {
  @ApiProperty({ type: [EquipmentMaintenanceLogResponseDto] })
  data: EquipmentMaintenanceLogResponseDto[];
  @ApiProperty() total: number;
}
