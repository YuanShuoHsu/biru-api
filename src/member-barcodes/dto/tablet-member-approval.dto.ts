import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsOptional, IsString, MaxLength } from 'class-validator';

import { PointsCouponDto } from '../../points/dto/points-response.dto.js';

import {
  MemberGrantCartDto,
  TabletMemberGrantResponseDto,
} from './member-barcode.dto.js';

export class TabletMemberApprovalResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: '會員用手機掃描的核准頁網址（SVG）' })
  qrSvg: string;
  @ApiProperty() expiresAt: Date;
}

export class TabletMemberApprovalStatusResponseDto {
  @ApiProperty({
    description: '會員核准後的會員授權；還沒核准時為 null',
    nullable: true,
    type: TabletMemberGrantResponseDto,
  })
  memberGrant: TabletMemberGrantResponseDto | null;

  @ApiProperty({
    description: '會員在手機上選的優惠券代碼；沒有選時為 null',
    nullable: true,
    type: String,
  })
  couponCode: string | null;
}

class TabletApprovalLineDto {
  @ApiProperty() name: string;
  @ApiProperty() quantity: number;
  @ApiProperty() amount: string;
}

export class TabletApprovalResponseDto extends MemberGrantCartDto {
  @ApiProperty() organizationSlug: string;
  @ApiProperty() organizationName: string;
  @ApiProperty() tabletName: string;
  @ApiProperty({
    description: '這張單的品項與金額',
    type: [TabletApprovalLineDto],
  })
  lines: TabletApprovalLineDto[];
  @ApiProperty({ description: '不用優惠券時的應付金額' }) total: string;
  @ApiProperty() currency: string;
  @ApiProperty({ description: '貓罐頭餘額' }) pointsBalance: number;
  @ApiProperty({
    description: '能用貓罐頭兌換、在這間門市使用的優惠券',
    type: [PointsCouponDto],
  })
  redeemableCoupons: PointsCouponDto[];
  @ApiProperty({ description: '兌換到的優惠券幾天內有效' })
  redeemedCouponValidDays: number;
  @ApiProperty() expiresAt: Date;
}

export class ApproveTabletApprovalDto {
  @ApiPropertyOptional({ description: '這張單要用的優惠券' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  couponCode?: string;
}
