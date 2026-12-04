import { Transform, type TransformFnParams } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { trim } from '../../common/utils/trim.js';

const toE164 = ({ value }: Pick<TransformFnParams, 'value'>): unknown =>
  typeof value === 'string'
    ? (parsePhoneNumberFromString(value)?.number ?? value)
    : value;

export class CreateWaitlistTicketDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Transform(trim)
  name: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  partySize: number;

  @ApiProperty({ description: 'E.164', example: '+886912345678' })
  @IsPhoneNumber()
  @Transform(toE164)
  phoneNumber: string;
}
