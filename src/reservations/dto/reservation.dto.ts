import { Transform, Type } from 'class-transformer';
import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  PickType,
} from '@nestjs/swagger';

import {
  IsInt,
  IsISO8601,
  IsOptional,
  IsRFC3339,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

import { trim } from '../../common/utils/trim.js';
import {
  reservationCancelReasonEnum,
  reservationStatusEnum,
  type ReservationCancelReason,
  type ReservationStatus,
} from '../../db/schema/reservations.js';
import { DATE_PATTERN } from '../../organizations/dto/special-hours.dto.js';
import { CreateWaitlistTicketDto } from '../../waitlist/dto/create-waitlist-ticket.dto.js';
import {
  reservationErrorCodes,
  type ReservationErrorCode,
} from '../reservation-errors.js';

const NOTE_MAX_LENGTH = 200;

export class ReservationAvailabilityQueryDto {
  @ApiProperty({
    description: '訂位日期（平台時區）',
    example: '2027-01-15',
  })
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  date: string;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  partySize: number;

  @ApiPropertyOptional({
    description: '修改訂位時帶自己的訂位，原本占用的桌位視為可訂',
  })
  @IsOptional()
  @IsString()
  reservationId?: string;
}

export class ReservationDatesResponseDto {
  @ApiProperty({
    description: '未來 30 天內有營業的日期；門市不開放訂位時為空陣列',
    example: ['2027-01-15'],
    type: [String],
  })
  dates: string[];

  @ApiProperty({
    description: '線上最多能訂幾人；門市不開放訂位時為 0',
  })
  maxPartySize: number;
}

export class ReservationSlotDto {
  @ApiProperty({ description: '這個時段是否還有桌可訂' }) available: boolean;
  @ApiProperty() startAt: Date;
}

export class ReservationAvailabilityResponseDto {
  @ApiProperty({
    description: '當天還能訂的時段，已滿的也列出',
    type: [ReservationSlotDto],
  })
  slots: ReservationSlotDto[];
}

export class CreateReservationDto extends PickType(CreateWaitlistTicketDto, [
  'name',
  'partySize',
  'phoneNumber',
] as const) {
  @ApiProperty({ description: '可訂時段的開始時間', type: Date })
  @IsRFC3339()
  @IsISO8601({ strict: true })
  startAt: string;

  @ApiPropertyOptional({
    maxLength: NOTE_MAX_LENGTH,
    nullable: true,
    type: String,
  })
  @IsOptional()
  @IsString()
  @MaxLength(NOTE_MAX_LENGTH)
  @Transform(trim)
  note?: string | null;
}

export class UpdateReservationDto extends PartialType(CreateReservationDto, {
  skipNullProperties: false,
}) {}

class ReservationOrganizationDto {
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
}

export class ReservationResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: ReservationOrganizationDto })
  organization: ReservationOrganizationDto;
  @ApiProperty({ enum: reservationStatusEnum.enumValues })
  status: ReservationStatus;
  @ApiProperty({
    enum: reservationCancelReasonEnum.enumValues,
    nullable: true,
  })
  cancelReason: ReservationCancelReason | null;
  @ApiProperty({ example: '2027-01-15' }) serviceDate: string;
  @ApiProperty() startAt: Date;
  @ApiProperty({ description: '桌位保留到幾點；1 人訂位為當天打烊' })
  endAt: Date;
  @ApiProperty() partySize: number;
  @ApiProperty({ description: '併桌時有多張', type: [Number] })
  tableNumbers: number[];
  @ApiProperty({ nullable: true, type: String }) name: string | null;
  @ApiProperty({ nullable: true, type: String }) phoneNumber: string | null;
  @ApiProperty({ nullable: true, type: String }) note: string | null;
  @ApiProperty({ description: '回覆保留的時間', nullable: true, type: Date })
  keptAt: Date | null;
  @ApiProperty({ nullable: true, type: Date }) seatedAt: Date | null;
  @ApiProperty({ description: '最早可以掃桌上 QR code 入座的時間' })
  checkInOpensAt: Date;
  @ApiProperty({ description: '遲到保留到幾點' }) heldUntil: Date;
  @ApiProperty({ description: '過了遲到保留時間就不能自己取消' })
  canCancel: boolean;
  @ApiProperty({ description: '開始前 2 小時內不能再修改' })
  canModify: boolean;
  @ApiProperty({ description: '現在取消會記幾次未到；不能取消時為 0' })
  cancelPenalty: number;
}

export class MyReservationsResponseDto {
  @ApiProperty({
    description: '還沒結束的訂位，依時間排序',
    type: [ReservationResponseDto],
  })
  upcoming: ReservationResponseDto[];

  @ApiProperty({
    description: '因多次未到而暫停線上訂位到這個時間，沒有暫停為 null',
    nullable: true,
    type: Date,
  })
  suspendedUntil: Date | null;
}

class TableCheckInDto {
  @ApiProperty({ example: '王＊＊', nullable: true, type: String })
  maskedName: string | null;
  @ApiProperty() partySize: number;
  @ApiProperty() startAt: Date;
}

export class ReservationTableStatusResponseDto {
  @ApiProperty({
    description: '現在可以在這張桌報到入座的訂位',
    nullable: true,
    type: TableCheckInDto,
  })
  checkIn: TableCheckInDto | null;

  @ApiProperty({
    description: '這張桌當天稍後的下一個訂位時間，可使用到這個時間為止',
    nullable: true,
    type: Date,
  })
  nextStartAt: Date | null;
}

export class ReservationErrorResponseDto {
  @ApiProperty({ enum: reservationErrorCodes }) code: ReservationErrorCode;
  @ApiProperty() error: string;
  @ApiProperty() message: string;
  @ApiPropertyOptional({
    description: 'code 為 reservationSuspended 時，恢復線上訂位的時間',
    type: Date,
  })
  suspendedUntil?: Date;
}
