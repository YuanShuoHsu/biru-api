import { ApiProperty } from '@nestjs/swagger';

import { IsBoolean } from 'class-validator';

export class SetMealSignatureDto {
  @ApiProperty({
    description: '是否同意以電子方式簽署就食名單；可隨時撤回',
  })
  @IsBoolean()
  agreed: boolean;
}
