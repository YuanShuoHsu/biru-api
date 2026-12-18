import { ApiProperty } from '@nestjs/swagger';

import { IsUrl, MaxLength, ValidateIf } from 'class-validator';

export class UpdateOrganizationReviewSettingsDto {
  @ApiProperty({
    description: '顧客送出訂單回饋後看到的 Google 評論連結；null 代表不顯示',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @IsUrl({ protocols: ['https'], require_protocol: true, disallow_auth: true })
  @MaxLength(2048)
  googleReviewUrl: string | null;
}
