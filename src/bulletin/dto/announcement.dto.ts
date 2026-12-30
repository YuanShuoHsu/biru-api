import { Transform } from 'class-transformer';
import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';
import { trim } from '../../common/utils/trim.js';
import { DATE_PATTERN } from '../../organizations/dto/special-hours.dto.js';

export const ANNOUNCEMENT_STATUSES = ['scheduled', 'active', 'ended'] as const;
export type AnnouncementStatus = (typeof ANNOUNCEMENT_STATUSES)[number];

export class CreateAnnouncementDto {
  @IsString() @IsNotEmpty() @MaxLength(100) @Transform(trim) title: string;

  @IsString() @IsNotEmpty() @MaxLength(4000) @Transform(trim) content: string;

  @ApiPropertyOptional({ description: '指定組別；空陣列為全店' })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  teamIds?: string[];

  @ApiProperty({ example: '2027-01-15', description: '開始日期（含）' })
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  startsOn: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    example: '2027-01-31',
    description: '結束日期（含）；不需要按已讀的公告必填',
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  endsOn?: string | null;

  @ApiProperty({ description: '員工是否要按已讀' })
  @IsBoolean()
  requiresRead: boolean;
}

export class UpdateAnnouncementDto extends PartialType(CreateAnnouncementDto, {
  skipNullProperties: false,
}) {
  @ApiPropertyOptional({
    description: '要求所有人重新確認：版本加一，先前的已讀不再算數',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  requestReread?: boolean;
}

export class CreateBrandAnnouncementDto extends OmitType(
  CreateAnnouncementDto,
  ['teamIds'] as const,
) {}

export class UpdateBrandAnnouncementDto extends OmitType(
  UpdateAnnouncementDto,
  ['teamIds'] as const,
) {}

export class AnnouncementQueryDto extends PickType(PaginationQueryDto, [
  'limit',
  'offset',
] as const) {}

class AnnouncementTeamDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
}

class AnnouncementBaseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '平台管理員發給所有門市的公告' })
  isBrandWide: boolean;
  @ApiProperty() title: string;
  @ApiProperty() content: string;
  @ApiProperty() startsOn: string;
  @ApiProperty({ nullable: true, type: String }) endsOn: string | null;
  @ApiProperty() requiresRead: boolean;
  @ApiProperty() version: number;
  @ApiProperty() createdByName: string;
  @ApiProperty() createdByEmail: string;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class MyAnnouncementDto extends AnnouncementBaseDto {
  @ApiProperty({
    nullable: true,
    type: Date,
    description: '自己看過目前版本的時間',
  })
  readAt: Date | null;
}

export class AnnouncementDto extends AnnouncementBaseDto {
  @ApiProperty({
    type: [String],
    description: '指定的組別，包含之後被刪除的；空陣列為全店',
  })
  teamIds: string[];
  @ApiProperty({ type: [AnnouncementTeamDto] }) teams: AnnouncementTeamDto[];
  @ApiProperty({
    enum: ANNOUNCEMENT_STATUSES,
    enumName: 'AnnouncementStatus',
  })
  status: AnnouncementStatus;
  @ApiProperty({ description: '本店看過目前版本的在職員工數' })
  readCount: number;
  @ApiProperty({ description: '本店要看這則公告的在職員工數' })
  audienceCount: number;
}

export class AnnouncementListResponseDto {
  @ApiProperty({ type: [AnnouncementDto] }) data: AnnouncementDto[];
  @ApiProperty() total: number;
}

export class AnnouncementIdDto {
  @ApiProperty() id: string;
}
