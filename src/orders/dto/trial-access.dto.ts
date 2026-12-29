import { ApiProperty } from '@nestjs/swagger';

export class TrialAccessResponseDto {
  @ApiProperty() allowed: boolean;
}
