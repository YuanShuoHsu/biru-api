import { ApiProperty } from '@nestjs/swagger';

export class WaitlistGroupDto {
  @ApiProperty({ example: 4 }) maxPartySize: number;
  @ApiProperty({ example: 3 }) minPartySize: number;
  @ApiProperty({ example: 'B' }) prefix: string;
}
