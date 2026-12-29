import { ApiProperty } from '@nestjs/swagger';

export class AttendanceOtherStoreShiftResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '這位員工在本店的員工編號' }) employeeId: string;
  @ApiProperty() employeeName: string;
  @ApiProperty() organizationName: string;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
}
