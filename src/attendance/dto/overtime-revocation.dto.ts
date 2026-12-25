import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class RequestOvertimeRevocationDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(1000) reason: string;
}

export class ReviewOvertimeRevocationDto {
  @IsIn(['approved', 'rejected']) status: 'approved' | 'rejected';
}
