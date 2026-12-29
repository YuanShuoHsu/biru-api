import { ApiProperty } from '@nestjs/swagger';

import { IsString, MaxLength } from 'class-validator';

export class UnsubscribeQueryDto {
  @ApiProperty({ description: '行銷信取消訂閱連結裡的簽章' })
  @IsString()
  @MaxLength(512)
  token: string;
}
