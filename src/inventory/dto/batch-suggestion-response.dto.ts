import { ApiProperty } from '@nestjs/swagger';

import { UNIT_FACTORS } from '../../common/constants/units.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import type { UnitCode } from '../../db/schema/inventory.js';
import {
  BATCH_SUGGESTION_REASONS,
  type BatchSuggestionReason,
} from '../batch-suggestions.js';

export class BatchSuggestionDto {
  @ApiProperty() ingredientId: string;
  @ApiProperty({ type: LocalizedTextDto }) name: LocalizedText;
  @ApiProperty({ enum: Object.keys(UNIT_FACTORS), enumName: 'UnitCode' })
  unitCode: UnitCode;
  @ApiProperty({ description: '目前庫存（基準單位）' })
  inventoryLevel: string;
  @ApiProperty({
    description:
      '採用日用量（訂單淨消耗加上被其他批次當原料扣掉的量，基準單位）的中位數；採用日不足時為 null',
    nullable: true,
    type: Number,
  })
  typicalUsage: number | null;
  @ApiProperty({ description: '過去 8 週同星期幾中採用的營業日數' })
  sampleDays: number;
  @ApiProperty({
    description: '今天營業日開始至今的用量（定義同 typicalUsage，基準單位）',
  })
  usedToday: number;
  @ApiProperty({
    description:
      '目前庫存中已過到期日、還沒報廢的批次剩餘量（基準單位），不計入可用庫存',
  })
  expiredQuantity: number;
  @ApiProperty({
    description: '每批產量（基準單位）；來源食譜沒有產量時為 null',
    nullable: true,
    type: Number,
  })
  yieldQuantity: number | null;
  @ApiProperty({
    description:
      '今天剩餘需求的上限（基準單位）：這個半成品只被每日限量品項的食譜用到時，為各品項今日剩餘份數 × 每份用量的合計；有任何不限量的用途時為 null',
    nullable: true,
    type: Number,
  })
  dailyLimitCap: number | null;
  @ApiProperty({ nullable: true, type: Number })
  suggestedBatches: number | null;
  @ApiProperty({
    enum: BATCH_SUGGESTION_REASONS,
    enumName: 'BatchSuggestionReason',
    nullable: true,
  })
  reason: BatchSuggestionReason | null;
}
