import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { languagesEnum, type Language } from '../../db/schema/enums.js';
import { PublicSpecialHoursDto } from '../../organizations/dto/special-hours.dto.js';
import {
  waitlistTicketStatusEnum,
  type WaitlistTicketStatus,
} from '../../db/schema/waitlist.js';

import {
  waitlistErrorCodes,
  type WaitlistErrorCode,
} from '../waitlist-errors.js';
import {
  STAFF_TRANSITION_STATUSES,
  type StaffTransitionStatus,
} from '../waitlist-rules.js';
import { WaitlistGroupDto } from './waitlist-group.dto.js';

class WaitlistGroupStatusDto extends WaitlistGroupDto {
  @ApiProperty({
    type: [String],
    description:
      '叫號中且未超過報到期限的號碼（不含已入座、過號或取消），最近叫號的在前，最多 5 筆',
    example: ['A008', 'A007'],
  })
  calledTicketNumbers: string[];
  @ApiPropertyOptional({
    description:
      '最近一次叫號的號碼（之後入座、過號或取消仍保留），尚未叫號為 null',
    example: 'A008',
  })
  currentTicketNumber: string | null;
  @ApiProperty({
    description:
      '現在取號大約要等的分鐘數，依最近兩小時的叫號速度推算；叫號不到三次時無法推算，為 null',
    nullable: true,
    type: Number,
  })
  estimatedWaitMinutes: number | null;
  @ApiProperty() waitingCount: number;
}

export class WaitlistStatusResponseDto {
  @ApiProperty({ description: '營業中但已過打烊前停止取號時間' })
  cutoff: boolean;
  @ApiProperty() enabled: boolean;
  @ApiProperty({ type: [WaitlistGroupStatusDto] })
  groups: WaitlistGroupStatusDto[];
  @ApiProperty({ description: '是否在營業時間內' }) open: boolean;
  @ApiProperty({
    type: [PublicSpecialHoursDto],
    description:
      '日期範圍涵蓋今天的特殊營業日（最多一筆）；open 與 cutoff 另外也套用了前一天特殊營業日延到今天凌晨的跨夜時段，該筆不列在這裡',
  })
  specialHours: PublicSpecialHoursDto[];
}

export class WaitlistTicketResponseDto {
  @ApiProperty({ description: '前方候位組數，非候位中為 0' })
  aheadCount: number;
  @ApiPropertyOptional() calledAt: Date | null;
  @ApiPropertyOptional({ description: '顧客回覆確認前往的時間' })
  confirmedAt: Date | null;
  @ApiProperty() createdAt: Date;
  @ApiPropertyOptional() endedAt: Date | null;
  @ApiPropertyOptional({ description: '叫號後的保留期限，非叫號中為 null' })
  holdUntil: Date | null;
  @ApiProperty() id: string;
  @ApiProperty() partySize: number;
  @ApiProperty() prefix: string;
  @ApiProperty({
    enum: waitlistTicketStatusEnum.enumValues,
    enumName: 'WaitlistTicketStatus',
  })
  status: WaitlistTicketStatus;
  @ApiProperty({ example: 'A012' }) ticketNumber: string;
}

export class WaitlistTicketDetailResponseDto extends WaitlistTicketResponseDto {
  @ApiPropertyOptional({
    description:
      '同組最近一次叫號的號碼，與候位狀態的 currentTicketNumber 相同',
    example: 'B003',
  })
  currentTicketNumber: string | null;
  @ApiProperty({
    description:
      '大約還要等的分鐘數，依同組最近兩小時的叫號速度推算；非候位中或叫號不到三次時為 null',
    nullable: true,
    type: Number,
  })
  estimatedWaitMinutes: number | null;
  @ApiPropertyOptional({
    description: '過號後可以回來報到的期限，不能報到為 null',
  })
  rejoinUntil: Date | null;
}

export class AdminWaitlistTicketDto extends WaitlistTicketResponseDto {
  @ApiProperty({
    description: '店員可將此號碼牌轉換到的狀態',
    enum: STAFF_TRANSITION_STATUSES,
    enumName: 'WaitlistTransitionStatus',
    isArray: true,
  })
  availableTransitions: StaffTransitionStatus[];
  @ApiPropertyOptional() email: string | null;

  @ApiProperty({
    description:
      '顧客收候位通知信實際使用的語言：email 屬於已驗證會員時為其帳號語言，否則為號碼牌設定的語言',
    enum: languagesEnum.enumValues,
  })
  lang: Language;

  @ApiProperty({ description: '已叫號且超過保留期限' }) overdue: boolean;
  @ApiPropertyOptional({
    description: '候位結束 30 天後清除個資，此時為 null',
    nullable: true,
  })
  name: string | null;

  @ApiPropertyOptional({
    description: '候位結束 30 天後清除個資，此時為 null',
    nullable: true,
  })
  phoneNumber: string | null;
}

export class WaitlistTicketListItemDto extends OmitType(
  AdminWaitlistTicketDto,
  ['aheadCount', 'availableTransitions', 'holdUntil', 'overdue'] as const,
) {}

export class AdminWaitlistResponseDto {
  @ApiProperty({ description: '營業中但已過打烊前停止取號時間' })
  cutoff: boolean;
  @ApiProperty() cutoffMinutes: number;
  @ApiProperty() enabled: boolean;
  @ApiProperty({ type: [WaitlistGroupDto] }) groups: WaitlistGroupDto[];
  @ApiProperty({ description: '是否在營業時間內' }) open: boolean;
  @ApiProperty({
    type: [PublicSpecialHoursDto],
    description:
      '日期範圍涵蓋今天的特殊營業日（最多一筆）；open 與 cutoff 另外也套用了前一天特殊營業日延到今天凌晨的跨夜時段，該筆不列在這裡',
  })
  specialHours: PublicSpecialHoursDto[];
  @ApiProperty({
    type: [AdminWaitlistTicketDto],
    description: '進行中的號碼牌與今日已結束的號碼牌',
  })
  tickets: AdminWaitlistTicketDto[];
}

export class WaitlistErrorResponseDto {
  @ApiProperty({ enum: waitlistErrorCodes, enumName: 'WaitlistErrorCode' })
  message: WaitlistErrorCode;
  @ApiPropertyOptional({
    description:
      '只在 waitlistIdempotencyConflict 時出現：先前以同一把 Idempotency-Key 建立的號碼牌 id',
  })
  ticketId?: string;
  @ApiProperty({ example: 'Conflict' }) error: string;
  @ApiProperty() statusCode: number;
  @ApiProperty() path: string;
  @ApiProperty() success: boolean;
  @ApiProperty() timestamp: string;
}

export class WaitlistTicketListResponseDto {
  @ApiProperty({ type: [WaitlistTicketListItemDto] })
  data: WaitlistTicketListItemDto[];
  @ApiProperty() total: number;
}
