import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { PICKUP_ADVANCE_DAYS } from '../../common/constants/pickup.js';

import { PublicSpecialHoursDto } from './special-hours.dto.js';

export class OrganizationResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  slug: string;

  @ApiPropertyOptional()
  logo: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiPropertyOptional()
  metadata: string | null;

  // https://schema.org/PostalAddress
  @ApiProperty()
  addressCountry: string;

  @ApiProperty()
  addressLocality: string;

  @ApiProperty()
  addressRegion: string;

  @ApiPropertyOptional()
  extendedAddress: string | null;

  @ApiPropertyOptional()
  postalCode: string | null;

  @ApiProperty()
  streetAddress: string;

  // https://schema.org/LocalBusiness
  @ApiPropertyOptional()
  hasMap: string | null;

  @ApiPropertyOptional()
  openingHours: string | null;

  @ApiPropertyOptional()
  telephone: string | null;

  @ApiProperty({ description: '店家目錄定價幣別', example: 'TWD' })
  currency: string;

  @ApiProperty({
    description: '自取最短準備時間（分鐘），全品牌統一，不能由門市設定',
    readOnly: true,
  })
  pickupLeadMinutes: number;

  @ApiProperty({
    description: '自取最多可提前預約的天數，全品牌統一，不能由門市設定',
    readOnly: true,
  })
  pickupMaxAdvanceDays: number;

  @ApiProperty({
    description: '打烊前幾分鐘停止自取，全品牌統一，不能由門市設定',
    readOnly: true,
  })
  pickupCutoffMinutes: number;

  @ApiPropertyOptional({
    deprecated: true,
    description:
      '最大的內用桌號，由桌位資料（dining-tables）推導；null 代表不開放內用',
    nullable: true,
    type: Number,
  })
  dineInTableCount: number | null;

  @ApiPropertyOptional({
    description: '停業時間；營業中為 null',
    nullable: true,
  })
  closedAt: Date | null;

  @ApiProperty({
    description:
      '尚未開幕，不接受訂單與候位；到開幕日當天（平台時區）自動變成 false',
  })
  comingSoon: boolean;

  @ApiProperty({
    description: '開幕日（平台時區）；null 代表未定或不顯示',
    example: '2027-03-01',
    nullable: true,
    type: String,
  })
  openingDate: string | null;

  @ApiProperty({ description: '門市可自建獨家品項、分類與客製選項' })
  allowLocalMenuItems: boolean;

  @ApiProperty({ description: '門市可自訂售價、促銷價與客製選項加價' })
  allowLocalPricing: boolean;

  @ApiProperty({
    description: '顧客送出訂單回饋後看到的 Google 評論連結；null 代表不顯示',
    nullable: true,
    type: String,
  })
  googleReviewUrl: string | null;
}

export class OrganizationDetailResponseDto extends OrganizationResponseDto {
  @ApiProperty({
    type: [PublicSpecialHoursDto],
    description: `與昨天到 ${PICKUP_ADVANCE_DAYS + 1} 天後（含兩端）重疊的特殊營業日；含昨天是因為前一天特殊營業日的跨夜時段會延到今天凌晨`,
  })
  specialHours: PublicSpecialHoursDto[];
}

export class MyOrganizationListItemDto extends OrganizationResponseDto {
  @ApiProperty({ description: '目前使用者可編輯組織資料' })
  canUpdate: boolean;

  @ApiProperty({
    description:
      '目前使用者有刪除權限；有訂單、出勤或薪資紀錄時依法須保存，不可刪除',
  })
  deletable: boolean;

  @ApiProperty({ description: '目前使用者以平台管理員身分加入這間門市' })
  joinedAsPlatformAdmin: boolean;
}
