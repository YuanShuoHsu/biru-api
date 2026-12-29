import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsRFC3339,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';
import {
  checklistItemTypeEnum,
  checklistTimingEnum,
  type ChecklistItemType,
  type ChecklistTiming,
} from '../../db/schema/checklists.js';

const CHECKLIST_ITEMS_MAX = 50;
export const MEASUREMENT_LIMIT = 99999;

export class ChecklistTemplateItemInputDto {
  @ApiProperty({ description: '既有項目的 id，帶上就更新該項目；不帶就新增' })
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID()
  id?: string;

  @IsString() @IsNotEmpty() @MaxLength(100) @Transform(trim) label: string;

  @ApiProperty({
    enum: checklistItemTypeEnum.enumValues,
    enumName: 'ChecklistItemType',
  })
  @IsIn(checklistItemTypeEnum.enumValues)
  type: ChecklistItemType;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '°C',
    description: '數值類型的單位；勾選類型會存成 null',
  })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  @Transform(trim)
  unit?: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: -18,
    description: '允許範圍下限（含）；勾選類型會存成 null',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MEASUREMENT_LIMIT)
  @Max(MEASUREMENT_LIMIT)
  minValue?: number | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    example: 7,
    description: '允許範圍上限（含）；勾選類型會存成 null',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MEASUREMENT_LIMIT)
  @Max(MEASUREMENT_LIMIT)
  maxValue?: number | null;
}

export class CreateChecklistTemplateDto {
  @IsString() @IsNotEmpty() @MaxLength(50) @Transform(trim) name: string;

  @ApiProperty({
    enum: checklistTimingEnum.enumValues,
    enumName: 'ChecklistTiming',
  })
  @IsIn(checklistTimingEnum.enumValues)
  timing: ChecklistTiming;

  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    type: [ChecklistTemplateItemInputDto],
    description:
      '依陣列順序排列；更新時帶上就以這份為準：有 id 的更新、沒有 id 的新增、沒列出的刪除',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CHECKLIST_ITEMS_MAX)
  @ArrayUnique((item?: ChecklistTemplateItemInputDto) => item?.id ?? item)
  @ValidateNested({ each: true })
  @Type(() => ChecklistTemplateItemInputDto)
  items: ChecklistTemplateItemInputDto[];
}

export class UpdateChecklistTemplateDto extends PartialType(
  CreateChecklistTemplateDto,
  { skipNullProperties: false },
) {
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      '畫面讀到的 updatedAt；範本之後被改過就回 409 checklistTemplateModified',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsRFC3339()
  @IsISO8601({ strict: true })
  expectedUpdatedAt?: string;
}

export class UpdateStoreChecklistTemplateDto {
  @ApiProperty({ description: '這間門市是否使用這份品牌共用範本' })
  @IsBoolean()
  enabled: boolean;

  @ApiProperty({
    type: [String],
    description: '這間門市不適用的品牌項目，例如沒有油炸機',
  })
  @IsArray()
  @ArrayMaxSize(CHECKLIST_ITEMS_MAX)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  excludedItemIds: string[];

  @ApiProperty({
    type: [ChecklistTemplateItemInputDto],
    description:
      '這間門市另外加的項目，排在品牌項目後面；以這份為準：有 id 的更新、沒有 id 的新增、沒列出的刪除',
  })
  @IsArray()
  @ArrayMaxSize(CHECKLIST_ITEMS_MAX)
  @ArrayUnique((item?: ChecklistTemplateItemInputDto) => item?.id ?? item)
  @ValidateNested({ each: true })
  @Type(() => ChecklistTemplateItemInputDto)
  items: ChecklistTemplateItemInputDto[];

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    description:
      '畫面讀到的 storeUpdatedAt；之後被改過就回 409 checklistTemplateModified',
  })
  @ValidateIf((_, value) => value !== null)
  @IsRFC3339()
  @IsISO8601({ strict: true })
  expectedStoreUpdatedAt: string | null;
}

class ChecklistTemplateItemDto {
  @ApiProperty() id: string;
  @ApiProperty() label: string;
  @ApiProperty({
    enum: checklistItemTypeEnum.enumValues,
    enumName: 'ChecklistItemType',
  })
  type: ChecklistItemType;
  @ApiProperty({ nullable: true, type: String }) unit: string | null;
  @ApiProperty({ nullable: true, type: Number }) minValue: number | null;
  @ApiProperty({ nullable: true, type: Number }) maxValue: number | null;
  @ApiProperty() sortOrder: number;
  @ApiProperty({ description: '門市在品牌共用範本上另外加的項目' })
  isStoreItem: boolean;
  @ApiProperty({ description: '品牌項目在這間門市不適用，不列入今天的檢查表' })
  excluded: boolean;
}

export class ChecklistTemplateDto {
  @ApiProperty() id: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: '品牌共用範本為 null',
  })
  organizationId: string | null;
  @ApiProperty() name: string;
  @ApiProperty({
    enum: checklistTimingEnum.enumValues,
    enumName: 'ChecklistTiming',
  })
  timing: ChecklistTiming;
  @ApiProperty({ description: '品牌共用範本在門市讀取時，為這間門市是否使用' })
  enabled: boolean;
  @ApiProperty() sortOrder: number;
  @ApiProperty({ type: [ChecklistTemplateItemDto] })
  items: ChecklistTemplateItemDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
  @ApiProperty({
    nullable: true,
    type: Date,
    description: '這間門市上次調整品牌共用範本的時間；沒調整過為 null',
  })
  storeUpdatedAt: Date | null;
}
