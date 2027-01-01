import { ApiProperty } from '@nestjs/swagger';

import { IsBoolean } from 'class-validator';

export class UpdateOrganizationDriveThruDto {
  @ApiProperty({ description: '門市有貓速通；false 時不接受貓速通訂單' })
  @IsBoolean()
  driveThruEnabled: boolean;
}
