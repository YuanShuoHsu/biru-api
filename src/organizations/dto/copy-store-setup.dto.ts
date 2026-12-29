import { ApiProperty } from '@nestjs/swagger';

import { IsNotEmpty, IsString } from 'class-validator';

export class CopyStoreSetupDto {
  @ApiProperty({ description: '要從哪間門市複製' })
  @IsString()
  @IsNotEmpty()
  sourceOrganizationId: string;
}

export class CopyStoreSetupResponseDto {
  @ApiProperty({ description: '複製了幾個工作站' }) kitchenStations: number;
  @ApiProperty({ description: '複製了幾個班別' }) shiftTypes: number;
}
