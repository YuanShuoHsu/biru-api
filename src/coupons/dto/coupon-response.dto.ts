import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  couponDiscountTypeEnum,
  couponIssueTriggerEnum,
  couponScopeEnum,
  userCouponSourceEnum,
  type CouponDiscountType,
  type CouponIssueTrigger,
  type CouponScope,
  type UserCouponSource,
} from '../../db/schema/coupons.js';
import {
  NEW_CUSTOMER_REFUSALS,
  type NewCustomerRefusal,
} from '../new-customers.js';

export class CouponResponseDto {
  @ApiProperty() id: string;
  @ApiPropertyOptional({ nullable: true, type: [String] })
  applicableOrganizationIds?: string[] | null;
  @ApiProperty() code: string;
  @ApiProperty() discountCurrency: string;
  @ApiProperty({
    enum: couponDiscountTypeEnum.enumValues,
    enumName: 'CouponDiscountType',
  })
  discountType: CouponDiscountType;
  @ApiProperty() discountValue: string;
  @ApiProperty({
    description:
      '單點的任一飲品免費一份：只抵品項本體的價格，客製加價與加購照收',
  })
  freeDrink: boolean;
  @ApiProperty() isActive: boolean;
  @ApiProperty() isClaimable: boolean;
  @ApiProperty() isPublic: boolean;
  @ApiPropertyOptional() issueMinSpend?: string | null;
  @ApiPropertyOptional({
    enum: couponIssueTriggerEnum.enumValues,
    enumName: 'CouponIssueTrigger',
    nullable: true,
  })
  issueTrigger?: CouponIssueTrigger | null;
  @ApiPropertyOptional() maxDiscountedQuantity?: number | null;
  @ApiPropertyOptional({ description: '指定的目錄品項 id', type: [String] })
  menuItemIds?: string[] | null;
  @ApiPropertyOptional({
    description: '指定品項的名稱清單（依 menuItemIds 順序，管理列表顯示用）',
    nullable: true,
    type: [String],
  })
  menuItemNames?: string[] | null;
  @ApiPropertyOptional({ description: '指定的目錄分類 id', type: [String] })
  menuSectionIds?: string[] | null;
  @ApiPropertyOptional({
    description: '指定分類的名稱清單（依 menuSectionIds 順序，管理列表顯示用）',
    nullable: true,
    type: [String],
  })
  menuSectionNames?: string[] | null;
  @ApiPropertyOptional() minSubtotal?: string | null;
  @ApiProperty() newCustomerOnly: boolean;
  @ApiPropertyOptional() perUserLimit?: number | null;
  @ApiPropertyOptional() pointsCost?: number | null;
  @ApiPropertyOptional({ type: [String] })
  requiredMenuSectionIds?: string[] | null;
  @ApiProperty({ enum: couponScopeEnum.enumValues, enumName: 'CouponScope' })
  scope: CouponScope;
  @ApiPropertyOptional() totalLimit?: number | null;
  @ApiProperty() usedCount: number;
  @ApiPropertyOptional() validFrom?: Date | null;
  @ApiPropertyOptional() validThrough?: Date | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

class CouponListItemDto extends CouponResponseDto {
  @ApiProperty({
    description: '已有顧客持有或已被訂單使用，不可刪除（只能停用）',
  })
  claimed: boolean;
  @ApiProperty({
    description: '這個列表端點對應的發放端點目前會接受（啟用、未過期、未發完）',
  })
  grantable: boolean;
  @ApiProperty({
    description:
      '已在會員錢包、未使用且未過券自己到期日的張數；和 usedCount 一起計入 totalLimit',
  })
  reservedCount: number;
}

export class CouponListResponseDto {
  @ApiProperty({ type: [CouponListItemDto] })
  data: CouponListItemDto[];
  @ApiProperty() total: number;
}

export class CustomerCouponDto {
  @ApiProperty() id: string;
  @ApiProperty() code: string;
  @ApiProperty() discountCurrency: string;
  @ApiProperty({
    enum: couponDiscountTypeEnum.enumValues,
    enumName: 'CouponDiscountType',
  })
  discountType: CouponDiscountType;
  @ApiProperty() discountValue: string;
  @ApiProperty({
    description:
      '單點的任一飲品免費一份：只抵品項本體的價格，客製加價與加購照收',
  })
  freeDrink: boolean;
  @ApiPropertyOptional() minSubtotal?: string | null;
  @ApiProperty({
    description: '限會員第一次消費使用；每人只能享一次新客優惠',
  })
  newCustomerOnly: boolean;
  @ApiProperty({ enum: couponScopeEnum.enumValues, enumName: 'CouponScope' })
  scope: CouponScope;
  @ApiPropertyOptional({
    description: '每筆訂單最多折幾份；null = 不限，scope 為 order 時不回傳',
    nullable: true,
    type: Number,
  })
  maxDiscountedQuantity?: number | null;
  @ApiPropertyOptional({
    description:
      '指定品項的名稱（依請求語言），略過已刪除的；scope 為 order 時不回傳',
    nullable: true,
    type: [String],
  })
  menuItemNames?: string[] | null;
  @ApiPropertyOptional({
    description:
      '指定分類的名稱（依請求語言），略過已刪除的；scope 為 order 時不回傳',
    nullable: true,
    type: [String],
  })
  menuSectionNames?: string[] | null;
  @ApiPropertyOptional({
    description:
      '需同時點購的分類名稱（依請求語言，點購其中之一即可），略過已刪除的；null = 沒有這個條件，空陣列 = 有條件但分類都已刪除（券因此無法使用）；scope 為 order 時不回傳',
    nullable: true,
    type: [String],
  })
  requiredMenuSectionNames?: string[] | null;
  @ApiPropertyOptional() validFrom?: Date | null;
  @ApiPropertyOptional() validThrough?: Date | null;
  @ApiProperty() isActive: boolean;
}

export class AvailableCouponDto extends CustomerCouponDto {
  @ApiPropertyOptional({ nullable: true }) userCouponId: string | null;
  @ApiProperty({ nullable: true, type: Date }) expiresAt: Date | null;
  @ApiProperty({
    description: '新客優惠，會員要先用 LINE 驗證才能使用',
  })
  verificationRequired: boolean;
}

export class ClaimableCouponDto extends CustomerCouponDto {
  @ApiProperty({ description: '目前登入者是否已領取' }) claimed: boolean;
  @ApiProperty({
    description: '新客優惠，會員要先用 LINE 驗證才能領取',
  })
  verificationRequired: boolean;
}

export class UserCouponResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: CustomerCouponDto }) coupon: CustomerCouponDto;
  @ApiProperty({
    enum: userCouponSourceEnum.enumValues,
    enumName: 'UserCouponSource',
  })
  source: UserCouponSource;
  @ApiPropertyOptional() usedAt?: Date | null;
  @ApiProperty({ nullable: true, type: Date }) expiresAt: Date | null;
  @ApiProperty() createdAt: Date;
}

export class MyCouponResponseDto extends UserCouponResponseDto {
  @ApiPropertyOptional({
    description: '限定門市的店名清單；null = 全部門市通用',
    nullable: true,
    type: [String],
  })
  applicableOrganizationNames?: string[] | null;
  @ApiPropertyOptional({
    description: '限定門市的 slug 清單；null = 全部門市通用',
    nullable: true,
    type: [String],
  })
  applicableOrganizationSlugs?: string[] | null;
  @ApiProperty({
    description: '限定的門市都已停業，這張券用不了；全部門市通用時為 false',
  })
  applicableOrganizationsClosed: boolean;
  @ApiProperty({
    description:
      '沒用過的新客優惠現在不能用的原因：firstPurchaseCompleted 已完成首次消費／newCustomerOfferUsed 另一張訂單已使用新客優惠；null = 不受限。訂單取消或全額退款後會恢復',
    enum: NEW_CUSTOMER_REFUSALS,
    enumName: 'NewCustomerRefusal',
    nullable: true,
  })
  newCustomerRefusal: NewCustomerRefusal | null;
  @ApiProperty({
    description:
      '換來這張券的預約訂單還能自行取消，要等開始製作後才能用；沒有這種訂單時為 false',
  })
  heldByOrder: boolean;
  @ApiProperty({ description: '還能用，且是上次查看「我的券」之後才拿到的' })
  isNew: boolean;
  @ApiProperty({ description: '還能用，且剩 7 天內到期' })
  isExpiringSoon: boolean;
}

export class MyClaimableCouponDto extends CustomerCouponDto {
  @ApiPropertyOptional({
    description: '限定門市的店名清單；null = 全部門市通用',
    nullable: true,
    type: [String],
  })
  applicableOrganizationNames?: string[] | null;
  @ApiPropertyOptional({
    description: '限定門市的 slug 清單；null = 全部門市通用',
    nullable: true,
    type: [String],
  })
  applicableOrganizationSlugs?: string[] | null;
  @ApiProperty({
    description:
      '會員要先用 LINE 驗證才能領取；註冊禮與生日券驗證後會自動發放，不用再領取',
  })
  verificationRequired: boolean;
}

const COUPON_RECIPIENT_STATUSES = ['used', 'unused', 'expired'] as const;

export type CouponRecipientStatus = (typeof COUPON_RECIPIENT_STATUSES)[number];

class CouponRecipientResponseDto {
  @ApiProperty() id: string;
  @ApiPropertyOptional({ nullable: true }) grantedByName?: string | null;
  @ApiPropertyOptional({ nullable: true }) grantedByEmail?: string | null;
  @ApiProperty({
    description: '發放者帳號已刪除（姓名與 email 因此為 null）',
  })
  grantedByDeleted: boolean;
  @ApiProperty({
    enum: userCouponSourceEnum.enumValues,
    enumName: 'UserCouponSource',
  })
  source: UserCouponSource;
  @ApiProperty({
    description:
      '未使用的券過了自己的到期日，或優惠券已過使用期限時為 expired；以 usedAt 欄位篩選時也用這三個值',
    enum: COUPON_RECIPIENT_STATUSES,
    enumName: 'CouponRecipientStatus',
  })
  status: CouponRecipientStatus;
  @ApiProperty() userEmail: string;
  @ApiPropertyOptional({ nullable: true }) usedAt?: Date | null;
  @ApiProperty({
    description:
      '最後可用的時刻：券自己的到期日（到期當下即失效，取前 1 毫秒）與優惠券使用期限取較早者；都沒有時為 null',
    nullable: true,
    type: Date,
  })
  expiresAt: Date | null;
  @ApiProperty({
    description: '使用這張券的訂單的訂單編號；未使用或訂單已刪除時為 null',
    nullable: true,
    type: String,
  })
  confirmationNumber: string | null;
  @ApiProperty({
    description: '使用這張券的訂單所屬門市；未使用或訂單已刪除時為 null',
    nullable: true,
    type: String,
  })
  organizationSlug: string | null;
  @ApiProperty() createdAt: Date;
}

export class CouponRecipientListResponseDto {
  @ApiProperty({ type: [CouponRecipientResponseDto] })
  data: CouponRecipientResponseDto[];
  @ApiProperty() total: number;
}
