import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';

import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsInt,
  IsISO8601,
  IsOptional,
  Matches,
  Min,
} from 'class-validator';

import {
  STORE_CLOSED_BY,
  type StoreClosedBy,
} from '../../common/utils/store-closure.js';
import { MAX_COMBINED_TABLES } from '../../dining-tables/dto/dining-table.dto.js';
import { DATE_PATTERN } from '../../organizations/dto/special-hours.dto.js';
import {
  STAFF_RESERVATION_STATUSES,
  type StaffReservationStatus,
} from '../reservation-transitions.js';

import { ReservationResponseDto } from './reservation.dto.js';

export const TABLE_WALK_INS = ['any', 'group', 'unavailable'] as const;
export type TableWalkIn = (typeof TABLE_WALK_INS)[number];

export const RESERVATION_SLIP_STATUSES = [
  'pending',
  'printed',
  'unknown',
] as const;
export type ReservationSlipStatus = (typeof RESERVATION_SLIP_STATUSES)[number];

export class AdminReservationsQueryDto {
  @ApiPropertyOptional({
    description: '營業日（平台時區），預設今天',
    example: '2027-01-15',
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  @IsISO8601({ strict: true })
  date?: string;
}

export class MoveReservationDto {
  @ApiProperty({ description: '換到的桌號，併桌時有多張', type: [Number] })
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_COMBINED_TABLES)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  tableNumbers: number[];
}

export class AdminReservationDto extends OmitType(ReservationResponseDto, [
  'canCancel',
  'canModify',
  'cancelPenalty',
  'organization',
] as const) {
  @ApiProperty({ enum: STAFF_RESERVATION_STATUSES, isArray: true })
  availableTransitions: StaffReservationStatus[];

  @ApiProperty({ description: '客人已入座，可以標記已離席' })
  canDepart: boolean;

  @ApiProperty({
    description: '標記已離席、釋出桌位的時間；此時 status 仍為 seated',
    nullable: true,
    type: Date,
  })
  departedAt: Date | null;

  @ApiProperty({
    description: '超過遲到保留時間還沒入座，門市那段時間不營業時不算',
  })
  overdue: boolean;

  @ApiProperty({
    description:
      '這個時間不營業的原因（openingHours 每週營業時間、specialHours 特殊營業日），還沒取消並通知客人；有營業時為 null',
    enum: STORE_CLOSED_BY,
    enumName: 'StoreClosedBy',
    nullable: true,
  })
  closedBy: StoreClosedBy | null;

  @ApiProperty({
    description:
      '快到開始時間，桌上還有其他客人；沒有空位可換時，這組客人排第一順位，等最先空出來的桌',
  })
  tableInUse: boolean;

  @ApiProperty({
    description:
      '預約小單：pending 還沒印出（發票機離線時會停在這裡）、printed 已印出、unknown 送出後沒收到結果；還不用印時為 null',
    enum: RESERVATION_SLIP_STATUSES,
    nullable: true,
  })
  slipStatus: ReservationSlipStatus | null;
}

export class AdminReservationsResponseDto {
  @ApiProperty({ example: '2027-01-15' }) date: string;

  @ApiProperty({
    description: '該營業日的訂位，依開始時間排序',
    type: [AdminReservationDto],
  })
  reservations: AdminReservationDto[];
}

export class OverdueReservationDayDto {
  @ApiProperty({ description: '營業日', example: '2027-01-15' }) date: string;

  @ApiProperty({
    description: '逾時後還沒標記入座、未到或取消的訂位筆數',
    example: 2,
  })
  count: number;
}

export class SeatedReservationDto extends PickType(ReservationResponseDto, [
  'id',
  'name',
  'startAt',
  'tableNumbers',
] as const) {}

export class ReservedTableDto {
  @ApiProperty() tableNumber: number;
  @ApiProperty() minPartySize: number;
  @ApiProperty() maxPartySize: number;

  @ApiProperty({
    description: '今天下一筆還沒入座的訂位時間',
    nullable: true,
    type: Date,
  })
  nextStartAt: Date | null;

  @ApiProperty({
    description: '已入座的訂位保留到幾點',
    nullable: true,
    type: Date,
  })
  seatedUntil: Date | null;

  @ApiProperty({
    description: '現在用這張桌的訂位，可以標記已離席',
    nullable: true,
    type: SeatedReservationDto,
  })
  seatedReservation: SeatedReservationDto | null;

  @ApiProperty({
    description:
      '現在能安排哪些現場客人：any 今天沒有訂位；group 下一筆訂位前還夠團體用餐；unavailable 不要安排',
    enum: TABLE_WALK_INS,
  })
  walkIn: TableWalkIn;
}
