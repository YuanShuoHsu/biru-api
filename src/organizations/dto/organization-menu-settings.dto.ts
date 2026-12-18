import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsBoolean, ValidateIf } from 'class-validator';

export class UpdateOrganizationMenuSettingsDto {
  @ApiPropertyOptional({
    description: '門市可自建獨家品項、分類與客製選項',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  allowLocalMenuItems?: boolean;

  @ApiPropertyOptional({
    description:
      '門市可自訂售價、促銷價與客製選項加價；關閉時沿用品牌建議售價與品牌促銷',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  allowLocalPricing?: boolean;
}
