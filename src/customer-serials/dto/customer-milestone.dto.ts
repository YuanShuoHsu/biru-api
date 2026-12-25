import { ApiProperty } from '@nestjs/swagger';

import { orderStatusEnum, type OrderStatus } from '../../db/schema/orders.js';
import {
  LEADERBOARD_SCOPES,
  type LeaderboardScope,
} from '../../leaderboards/dto/leaderboard-query.dto.js';

export class CustomerMilestoneDto {
  @ApiProperty({
    description: '全品牌或這間門市的里程碑',
    enum: LEADERBOARD_SCOPES,
    enumName: 'LeaderboardScope',
  })
  scope: LeaderboardScope;
  @ApiProperty({ description: '第幾位顧客', example: 100 })
  serial: number;
}

export class CustomerMilestoneOrderChangeDto {
  @ApiProperty({
    enum: orderStatusEnum.enumValues,
    enumName: 'OrderStatus',
    nullable: true,
  })
  before: OrderStatus | null;
  @ApiProperty({ enum: orderStatusEnum.enumValues, enumName: 'OrderStatus' })
  after: OrderStatus;
  @ApiProperty() actorName: string;
  @ApiProperty() actorEmail: string;
  @ApiProperty() createdAt: Date;
}

export class CustomerMilestoneRewardDto {
  @ApiProperty({ nullable: true, type: Number })
  points: number | null;
  @ApiProperty({ nullable: true, type: String })
  couponCode: string | null;
  @ApiProperty({
    description: '發給會員的時間；優惠券暫時不能發時為 null，之後會再試',
    nullable: true,
    type: Date,
  })
  issuedAt: Date | null;
  @ApiProperty({
    description: '因全額退款收回的時間',
    nullable: true,
    type: Date,
  })
  revokedAt: Date | null;
}

export class CustomerMilestoneRecordDto extends CustomerMilestoneDto {
  @ApiProperty() id: string;
  @ApiProperty() reachedAt: Date;
  @ApiProperty({
    description: '有值表示得獎的消費已全額退款，號碼讓給下一位',
    nullable: true,
    type: Date,
  })
  revokedAt: Date | null;
  @ApiProperty({
    description: '得主；帳號刪除後為 null',
    nullable: true,
    type: String,
  })
  userName: string | null;
  @ApiProperty({ nullable: true, type: String })
  userEmail: string | null;
  @ApiProperty() orderId: string;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ nullable: true, type: String })
  confirmationNumber: string | null;
  @ApiProperty() organizationName: string;
  @ApiProperty({
    description: '達到當下設定的獎勵；沒設定獎勵為 null',
    nullable: true,
    type: CustomerMilestoneRewardDto,
  })
  reward: CustomerMilestoneRewardDto | null;
  @ApiProperty({
    description:
      '得獎訂單的狀態變更與操作者，由舊到新；和異動紀錄一樣保存 12 個月',
    type: [CustomerMilestoneOrderChangeDto],
  })
  orderChanges: CustomerMilestoneOrderChangeDto[];
}
