import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsRFC3339,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export const HANDBOOK_CHANGE_TYPES = ['added', 'updated', 'removed'] as const;
export type HandbookChangeType = (typeof HANDBOOK_CHANGE_TYPES)[number];

class HandbookSectionInputDto {
  @ApiPropertyOptional({
    description: '既有段落的 id；不帶就是新段落',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  id?: string;

  @IsString() @IsNotEmpty() @MaxLength(100) @Transform(trim) title: string;

  @ApiProperty({ description: '純文字、清單（- 或 1.）與連結' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  @Transform(trim)
  content: string;
}

class HandbookDraftVersionDto {
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      '畫面讀到的草稿 updatedAt，還沒存過時為 null；草稿之後被改過就回 409 handbookDraftModified',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  expectedUpdatedAt: string | null;
}

export class UpdateHandbookDraftDto extends HandbookDraftVersionDto {
  @ApiProperty({
    type: [HandbookSectionInputDto],
    description: '依陣列順序排列，以這份為準',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((section?: HandbookSectionInputDto) => section?.id ?? section)
  @ValidateNested({ each: true })
  @Type(() => HandbookSectionInputDto)
  sections: HandbookSectionInputDto[];
}

export class PublishHandbookDto extends HandbookDraftVersionDto {
  @ApiProperty({
    description: '要求所有人重新確認；第一次發布一律要確認',
  })
  @IsBoolean()
  requiresRead: boolean;
}

export class HandbookSectionDto {
  @ApiProperty() id: string;
  @ApiProperty() title: string;
  @ApiProperty() content: string;
}

export class HandbookChangeDto {
  @ApiProperty() sectionId: string;
  @ApiProperty() title: string;
  @ApiProperty({
    enum: HANDBOOK_CHANGE_TYPES,
    enumName: 'HandbookChangeType',
  })
  type: HandbookChangeType;
}

export class HandbookDraftDto {
  @ApiProperty({ type: [HandbookSectionDto] }) sections: HandbookSectionDto[];
  @ApiProperty({
    nullable: true,
    type: Date,
    description: '還沒存過草稿時為 null，內容取自目前版本或預設守則',
  })
  updatedAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) updatedByName: string | null;
  @ApiProperty({ nullable: true, type: String }) updatedByEmail: string | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: '目前版本，還沒發布過時為 null',
  })
  publishedVersion: number | null;
  @ApiProperty({
    type: [HandbookChangeDto],
    description: '草稿與目前版本的差異',
  })
  changes: HandbookChangeDto[];
  @ApiProperty({
    description: '草稿與目前版本不同（含只調整順序），可以發布',
  })
  publishable: boolean;
}

export class HandbookDto {
  @ApiProperty() version: number;
  @ApiProperty({ type: [HandbookSectionDto] }) sections: HandbookSectionDto[];
  @ApiProperty() publishedAt: Date;
  @ApiProperty({ description: '自己還要看完並確認' }) needsRead: boolean;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: '自己上次確認的版本，沒確認過時為 null',
  })
  readVersion: number | null;
  @ApiProperty({ nullable: true, type: Date }) readAt: Date | null;
  @ApiProperty({
    type: [HandbookChangeDto],
    description: '與自己上次確認的版本相比改了哪幾段；沒確認過時為空陣列',
  })
  changes: HandbookChangeDto[];
}

export class HandbookVersionDto {
  @ApiProperty() version: number;
  @ApiProperty() requiresRead: boolean;
  @ApiProperty() publishedAt: Date;
  @ApiProperty() publishedByName: string;
  @ApiProperty() publishedByEmail: string;
  @ApiProperty({
    type: [HandbookChangeDto],
    description: '與前一版相比；第一版為空陣列',
  })
  changes: HandbookChangeDto[];
}
