import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import {
  IsLocalizedText,
  IsCompleteLocalizedText,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { emptyLocalizedTextToNull } from '../../common/utils/localized-text.js';
import {
  staffBenefitEnum,
  type LocalizedText,
  type StaffBenefit,
} from '../../db/schema/enums.js';

export class CreateCatalogSectionDto {
  @ApiPropertyOptional({
    description:
      '上層分類；品牌分類的上層只能是品牌分類，獨家分類的上層只能是品牌分類或同門市的獨家分類',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  parentCatalogSectionId?: string | null;

  @ApiProperty({
    type: LocalizedTextDto,
    example: { 'zh-TW': '主餐', en: 'Main Course' },
  })
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @ApiPropertyOptional({ type: LocalizedTextDto, nullable: true })
  @IsOptional()
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  @Transform(({ value }: { value: unknown }) => emptyLocalizedTextToNull(value))
  description?: LocalizedText | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  @IsOptional()
  @IsString()
  image?: string | null;

  @ApiPropertyOptional({
    description:
      '其下品項算哪一種員工免費額度；null 時沿用上層分類，最上層為 null 則不適用',
    enum: staffBenefitEnum.enumValues,
    enumName: 'StaffBenefit',
    nullable: true,
  })
  @IsOptional()
  @IsEnum(staffBenefitEnum.enumValues)
  staffBenefit?: StaffBenefit | null;
}

// 員工福利全品牌統一，只有平台管理員能設定
export class CreateStoreCatalogSectionDto extends OmitType(
  CreateCatalogSectionDto,
  ['staffBenefit'] as const,
) {}
