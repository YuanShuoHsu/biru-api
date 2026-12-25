import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class ReleaseAttendanceShiftDto {
  @IsUUID() shiftId: string;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) reason: string;
}

export class SwapAttendanceShiftDto extends ReleaseAttendanceShiftDto {
  @ApiProperty({ description: '同事要換給你的班' })
  @IsUUID()
  counterpartShiftId: string;
}

export class SwapCandidatesQueryDto {
  @ApiProperty({ description: '自己要換出去的班' })
  @IsUUID()
  shiftId: string;
}

export class ReviewShiftSwapDto {
  @IsIn(['approved', 'rejected']) status: 'approved' | 'rejected';
}

export class SwapCandidateResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() employeeName: string;
  @ApiProperty({ nullable: true, type: String }) teamName: string | null;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
}

export class ClaimableShiftResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ nullable: true, type: String }) teamName: string | null;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
  @ApiPropertyOptional({
    description: '自己已送出、等主管審核的認領申請',
    nullable: true,
    type: String,
  })
  claimId: string | null;
}

export class OpenShiftResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ nullable: true, type: String }) teamId: string | null;
  @ApiProperty({ nullable: true, type: String }) teamName: string | null;
  @ApiProperty({
    description: '讓出這個班的員工；發布時缺人的時段為 null',
    nullable: true,
    type: String,
  })
  releasedByName: string | null;
  @ApiProperty() startsAt: Date;
  @ApiProperty() endsAt: Date;
  @ApiProperty({ description: '等主管審核的認領人數' }) claims: number;
}
