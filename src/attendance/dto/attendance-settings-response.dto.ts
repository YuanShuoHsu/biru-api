import { ApiProperty, OmitType } from '@nestjs/swagger';

import { SaveAttendanceSettingsDto } from './save-attendance-settings.dto.js';

export class AttendanceSettingsResponseDto extends OmitType(
  SaveAttendanceSettingsDto,
  ['expectedUpdatedAt'] as const,
) {
  @ApiProperty() organizationId: string;
  @ApiProperty() updatedAt: Date;
}
