import { Transform } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';

export class CreateManualPrintJobDto {
  @IsString() @IsNotEmpty() @MaxLength(1000) @Transform(trim) text: string;

  @IsInt() @Min(1) @Max(10) copies: number;
}

export class ManualPrintJobResponseDto {
  id: string;
}
