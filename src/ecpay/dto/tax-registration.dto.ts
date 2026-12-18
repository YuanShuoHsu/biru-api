import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsISO8601, Matches, ValidateIf } from 'class-validator';

import { IsBusinessNumber } from '../../common/decorators/is-business-number.decorator.js';
import { trim } from '../../common/utils/trim.js';

const NullableDate = () =>
  applyDecorators(
    ApiProperty({ type: String, format: 'date', nullable: true }),
    ValidateIf((_, value) => value !== null),
    Matches(/^\d{4}-\d{2}-\d{2}$/),
    IsISO8601({ strict: true }),
  );

export class TaxRegistrationDto {
  @ApiProperty({ type: String, nullable: true })
  @Transform(trim)
  @ValidateIf((_, value) => value !== null)
  @IsBusinessNumber()
  taxId: string | null;

  @NullableDate() taxSuspendedFrom: string | null;
  @NullableDate() taxResumedOn: string | null;
  @NullableDate() taxDeregisteredOn: string | null;
}
