import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
} from 'class-validator';

import {
  STORE_CLOSED_BY,
  type StoreClosedBy,
} from '../../common/utils/store-closure.js';
import { OrderResponseDto } from '../../orders/dto/order-response.dto.js';
import { ReservationResponseDto } from '../../reservations/dto/reservation.dto.js';
import { WaitlistTicketListItemDto } from '../../waitlist/dto/waitlist-response.dto.js';

const CLOSED_BY = {
  description:
    '不營業的原因：openingHours 每週營業時間、specialHours 特殊營業日',
  enum: STORE_CLOSED_BY,
  enumName: 'StoreClosedBy',
} as const;

export class SpecialHoursAffectedOrderDto extends PickType(OrderResponseDto, [
  'customer',
  'id',
  'orderNumber',
  'orderStatus',
  'paymentDate',
  'paymentMethod',
  'pickupTime',
  'total',
] as const) {
  @ApiProperty(CLOSED_BY)
  closedBy: StoreClosedBy;
}

class SpecialHoursAffectedTicketDto extends PickType(
  WaitlistTicketListItemDto,
  [
    'calledAt',
    'createdAt',
    'email',
    'id',
    'name',
    'partySize',
    'phoneNumber',
    'status',
    'ticketNumber',
  ] as const,
) {}

export class SpecialHoursAffectedReservationDto extends PickType(
  ReservationResponseDto,
  [
    'endAt',
    'id',
    'name',
    'partySize',
    'phoneNumber',
    'startAt',
    'tableNumbers',
  ] as const,
) {
  @ApiProperty(CLOSED_BY)
  closedBy: StoreClosedBy;
}

const WITHOUT_ORDER_PERMISSION = '沒有訂單更新權限時省略';

export class SpecialHoursAffectedDto {
  @ApiPropertyOptional({
    type: [SpecialHoursAffectedOrderDto],
    description: `已付款、可經綠界全額退款（信用卡、Apple Pay）或金額為 0 元的自取訂單；${WITHOUT_ORDER_PERMISSION}`,
  })
  refundOrders?: SpecialHoursAffectedOrderDto[];

  @ApiPropertyOptional({
    type: [SpecialHoursAffectedOrderDto],
    description: `已付款、金額大於 0 元、須由店員另外退款的自取訂單（信用卡、Apple Pay 以外的付款方式）；${WITHOUT_ORDER_PERMISSION}`,
  })
  manualRefundOrders?: SpecialHoursAffectedOrderDto[];

  @ApiPropertyOptional({
    type: [SpecialHoursAffectedOrderDto],
    description: `尚未付款的自取訂單；${WITHOUT_ORDER_PERMISSION}`,
  })
  unpaidOrders?: SpecialHoursAffectedOrderDto[];

  @ApiPropertyOptional({
    type: [SpecialHoursAffectedTicketDto],
    description:
      '今天特殊公休或已過特殊時段打烊時間時，今天仍在候位或叫號中的號碼；沒有候位更新權限時省略',
  })
  waitlistTickets?: SpecialHoursAffectedTicketDto[];

  @ApiPropertyOptional({
    type: [SpecialHoursAffectedReservationDto],
    description:
      '時間落在非營業時段（每週營業時間或特殊營業日）、還沒入座的訂位；沒有訂位更新權限時省略',
  })
  reservations?: SpecialHoursAffectedReservationDto[];
}

const PROCESS_LIMIT = 100;

export class ProcessSpecialHoursAffectedDto {
  @ApiPropertyOptional({
    type: [String],
    description: '預覽時列出的自取訂單 id；需要訂單更新與退款權限',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROCESS_LIMIT)
  @ArrayUnique()
  @IsString({ each: true })
  orderIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: '預覽時列出的候位號碼 id；需要候位更新權限',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROCESS_LIMIT)
  @ArrayUnique()
  @IsString({ each: true })
  ticketIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: '預覽時列出的訂位 id；需要訂位更新權限',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PROCESS_LIMIT)
  @ArrayUnique()
  @IsString({ each: true })
  reservationIds?: string[];
}

export const SPECIAL_HOURS_PROCESS_STATUSES = [
  'cancelled',
  'failed',
  'manualRefundRequired',
  'refundPending',
  'refunded',
  'skipped',
] as const;

export type SpecialHoursProcessStatus =
  (typeof SPECIAL_HOURS_PROCESS_STATUSES)[number];

export class SpecialHoursProcessResultDto {
  @ApiProperty()
  id: string;

  @ApiProperty({
    enum: SPECIAL_HOURS_PROCESS_STATUSES,
    enumName: 'SpecialHoursProcessStatus',
    description:
      'refunded：已全額退款（0 元訂單不經綠界），有 email 時寄信；refundPending：已送出綠界退款但尚未確認，確認後才寄信，不必再送；cancelled：已取消（有 email 時寄信）；manualRefundRequired：非綠界付款且金額大於 0 元，未處理，須由店員另外退款；skipped：已不受影響或已不在進行中，未處理；failed：處理失敗，維持原狀，可再送一次。重送時依目前狀態回報：已因公休退款的訂單回 refunded／refundPending，已取消且取貨時間仍在公休時段的未付款訂單、已因公休取消的候位號碼與訂位回 cancelled',
  })
  status: SpecialHoursProcessStatus;

  @ApiPropertyOptional({ description: '失敗時的錯誤代碼' })
  code?: string;

  @ApiPropertyOptional({ description: '失敗時的錯誤訊息' })
  message?: string;
}

export class SpecialHoursProcessResponseDto {
  @ApiProperty({ type: [SpecialHoursProcessResultDto] })
  orders: SpecialHoursProcessResultDto[];

  @ApiProperty({ type: [SpecialHoursProcessResultDto] })
  waitlistTickets: SpecialHoursProcessResultDto[];

  @ApiProperty({ type: [SpecialHoursProcessResultDto] })
  reservations: SpecialHoursProcessResultDto[];
}
