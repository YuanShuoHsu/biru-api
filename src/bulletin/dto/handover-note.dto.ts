import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { trim } from '../../common/utils/trim.js';

export class CreateHandoverNoteDto {
  @ApiProperty({ description: '交接內容，不要填客人的姓名與電話' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @Transform(trim)
  content: string;
}

export class UpdateHandoverNoteDto {
  @ApiProperty({ description: 'true 標記已處理，false 改回未處理' })
  @IsBoolean()
  resolved: boolean;
}

export class HandoverNoteQueryDto extends PickType(PaginationQueryDto, [
  'limit',
  'offset',
] as const) {
  @ApiPropertyOptional({
    description: 'true 只列已處理的，false 只列還沒處理的',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  resolved?: boolean;
}

export class HandoverNoteDto {
  @ApiProperty() id: string;
  @ApiProperty() content: string;
  @ApiProperty() createdByName: string;
  @ApiProperty() createdByEmail: string;
  @ApiProperty() createdAt: Date;
  @ApiProperty({ nullable: true, type: String }) resolvedByName: string | null;
  @ApiProperty({ nullable: true, type: String }) resolvedByEmail: string | null;
  @ApiProperty({ nullable: true, type: Date }) resolvedAt: Date | null;
  @ApiProperty({ description: '自己寫的，或有權限刪除別人寫的' })
  canDelete: boolean;
}

export class HandoverNoteListResponseDto {
  @ApiProperty({ type: [HandoverNoteDto] }) data: HandoverNoteDto[];
  @ApiProperty() total: number;
}
