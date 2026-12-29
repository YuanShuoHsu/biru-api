import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsRFC3339,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

import {
  IsLocalizedText,
  MaxLocalizedTextLength,
} from '../../common/decorators/is-localized-text.decorator.js';
import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import { emptyLocalizedTextToNull } from '../../common/utils/localized-text.js';
import {
  emailCampaignStatusEnum,
  type EmailCampaignStatus,
} from '../../db/schema/email-campaigns.js';
import {
  languagesEnum,
  type Language,
  type LocalizedText,
} from '../../db/schema/enums.js';

// 前台會自己加上收件人的語系，路徑不能帶語系，也不能是 // 開頭的外部網址
const SITE_PATH_PATTERN = new RegExp(
  `^/(?!/|(?:${languagesEnum.enumValues.join('|')})(?:[/?#]|$))[^\\s\\\\]*$`,
);

export class SaveEmailCampaignDto {
  @ApiProperty({
    description: '繁體中文必填；沒填的語言改寄繁體中文',
    type: LocalizedTextDto,
  })
  @IsLocalizedText()
  @MaxLocalizedTextLength(100)
  subject: LocalizedText;

  @ApiProperty({
    description: '純文字，每行一段；繁體中文必填',
    type: LocalizedTextDto,
  })
  @IsLocalizedText()
  @MaxLocalizedTextLength(5000)
  body: LocalizedText;

  @ApiProperty({
    description: '按鈕文字；null 代表沒有按鈕，要和 actionPath 一起填',
    nullable: true,
    type: LocalizedTextDto,
  })
  @Transform(({ value }) => emptyLocalizedTextToNull(value))
  @ValidateIf((_, value) => value !== null)
  @IsLocalizedText()
  @MaxLocalizedTextLength(40)
  actionLabel: LocalizedText | null;

  @ApiProperty({
    description: '前台的站內路徑，不含語系',
    example: '/order/pickup/biru',
    nullable: true,
    type: String,
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500)
  @Matches(SITE_PATH_PATTERN)
  actionPath: string | null;
}

export class SendEmailCampaignDto {
  @ApiPropertyOptional({
    description: '預約寄送的時間；未帶為立即寄出',
    format: 'date-time',
    type: String,
  })
  @IsOptional()
  @IsRFC3339()
  scheduledAt?: string;
}

export class TestEmailCampaignDto {
  @ApiProperty({ enum: languagesEnum.enumValues })
  @IsEnum(languagesEnum.enumValues)
  lang: Language;
}

class EmailCampaignDeliveriesDto {
  @ApiProperty({ description: '開始寄送時的收件人數' }) total: number;
  @ApiProperty() sent: number;
  @ApiProperty({ description: '寄送失敗或結果不明，不會再重寄' })
  failed: number;
  @ApiProperty({ description: '輪到時已取消訂閱、停權或刪除帳號' })
  skipped: number;
}

export class EmailCampaignResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: LocalizedTextDto }) subject: LocalizedText;
  @ApiProperty({ type: LocalizedTextDto }) body: LocalizedText;
  @ApiProperty({ nullable: true, type: LocalizedTextDto })
  actionLabel: LocalizedText | null;
  @ApiProperty({ nullable: true, type: String }) actionPath: string | null;
  @ApiProperty({
    enum: emailCampaignStatusEnum.enumValues,
    enumName: 'EmailCampaignStatus',
  })
  status: EmailCampaignStatus;
  @ApiProperty({
    description: '開始寄送的時間；草稿為 null',
    nullable: true,
    type: Date,
  })
  scheduledAt: Date | null;
  @ApiProperty({
    description: '寄完或取消的時間',
    nullable: true,
    type: Date,
  })
  endedAt: Date | null;
  @ApiProperty({ nullable: true, type: String }) createdByName: string | null;
  @ApiProperty({ nullable: true, type: String }) createdByEmail: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
  @ApiProperty({ type: EmailCampaignDeliveriesDto })
  deliveries: EmailCampaignDeliveriesDto;
}

export class EmailCampaignListResponseDto {
  @ApiProperty({ type: [EmailCampaignResponseDto] })
  data: EmailCampaignResponseDto[];
  @ApiProperty() total: number;
}

export class EmailCampaignAudienceDto {
  @ApiProperty({ description: '現在寄出會收到的會員數' }) recipients: number;
  @ApiProperty({ description: '所有通知信合計每天最多寄出的封數' })
  dailyLimit: number;
  @ApiProperty({
    description: '預計幾天寄完；每日上限為 0 時為 null',
    nullable: true,
    type: Number,
  })
  estimatedDays: number | null;
}
