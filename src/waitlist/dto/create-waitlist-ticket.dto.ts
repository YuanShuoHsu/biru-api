import { Transform, type TransformFnParams } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPhoneNumber,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { trim } from '../../common/utils/trim.js';
import { languagesEnum, type Language } from '../../db/schema/enums.js';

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

export class StaffWaitlistTicketDto extends CreateWaitlistTicketDto {
  @ApiPropertyOptional({
    description:
      '顧客收候位通知信的語言（email 屬於已驗證會員時改用其帳號語言）；未帶時，代客登記取請求語系、修改保留原值',
    enum: languagesEnum.enumValues,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(languagesEnum.enumValues)
  lang?: Language;
}
