import { ApiProperty, IntersectionType } from '@nestjs/swagger';

import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';
import {
  sharedCartAvatarEnum,
  sharedCartParticipantStatusEnum,
  type SharedCartAvatar,
  type SharedCartParticipantStatus,
} from '../../db/schema/shared-carts.js';
import { SharedCartItemDto } from './shared-cart.dto.js';
import {
  OrderItemPriceDto,
  OrderItemUnavailableDto,
} from '../../orders/dto/order-quote.dto.js';

class SharedCartProfileResponseDto {
  id: string;

  @ApiProperty({
    enum: sharedCartAvatarEnum.enumValues,
    enumName: 'SharedCartAvatar',
  })
  avatar: SharedCartAvatar;

  nickname: string;

  @ApiProperty({
    description: '頭像為 member 時的會員頭像',
    nullable: true,
    type: String,
  })
  image: string | null;
}

class SharedCartMeResponseDto extends SharedCartProfileResponseDto {
  @ApiProperty({ description: '暱稱是自動產生的「匿名＋動物」' })
  anonymous: boolean;

  @ApiProperty({
    description:
      'pending 時看不到單內的參與者、品項與加入請求，也不能修改或送單',
    enum: sharedCartParticipantStatusEnum.enumValues,
    enumName: 'SharedCartParticipantStatus',
  })
  status: SharedCartParticipantStatus;

  @ApiProperty({
    description:
      '以 carryOver 帶入自己購物車的時間；在這張單還沒帶入過時為 null',
    nullable: true,
    type: Date,
  })
  carriedOverAt: Date | null;
}

class SharedCartParticipantResponseDto extends SharedCartProfileResponseDto {
  isMe: boolean;
}

class SharedCartRequestResponseDto extends SharedCartProfileResponseDto {
  requestedAt: Date;
  expiresAt: Date;
}

class SharedCartItemResponseDto extends IntersectionType(
  SharedCartItemDto,
  OrderItemPriceDto,
) {
  id: string;
  participantId: string;
}

class SharedCartOutgoingRequestDto {
  requestedAt: Date;
  expiresAt: Date;
}

class SharedCartCheckoutDto {
  participantId: string;
  lockedUntil: Date;
}

class SharedCartPendingPaymentDto {
  @ApiProperty({
    description: '送出這張訂單的參與者；可能已離開而不在 participants',
    nullable: true,
    type: String,
  })
  participantId: string | null;
}

export class SharedCartResponseDto {
  @ApiProperty({
    description: '待允許時為 null：單號會因拒絕而換發，允許後才看得到新的單號',
    nullable: true,
    type: String,
  })
  code: string | null;

  @ApiProperty({ enum: orderModeEnum.enumValues })
  mode: OrderMode;

  @ApiProperty({ nullable: true, type: Number })
  tableNumber: number | null;

  @ApiProperty({
    description: '已加入時為整張單的失效時間；待允許時為這筆加入請求的失效時間',
  })
  expiresAt: Date;

  me: SharedCartMeResponseDto;

  @ApiProperty({
    description:
      '正在結帳的人與鎖定的失效時間：最後一次延長後 2 分鐘，且不超過開始結帳後 10 分鐘。鎖定期間只有他能修改品項、移除參與者或允許加入，單內任何人都不能離開。沒有人在結帳或待允許時為 null',
    nullable: true,
    type: SharedCartCheckoutDto,
  })
  checkout: SharedCartCheckoutDto | null;

  @ApiProperty({
    description:
      '已送出、還在等線上付款結果的最新一張訂單；它的品項要等確定沒付成功或付款的人取消才會回到 items。沒有這種訂單或待允許時為 null',
    nullable: true,
    type: SharedCartPendingPaymentDto,
  })
  pendingPayment: SharedCartPendingPaymentDto | null;

  @ApiProperty({
    description:
      '已加入這張單、同時在等另一張單允許時的那筆請求；允許的那一刻才離開這張單',
    nullable: true,
    type: SharedCartOutgoingRequestDto,
  })
  outgoingRequest: SharedCartOutgoingRequestDto | null;

  @ApiProperty({
    description: '已加入的參與者；待允許時為空',
    type: [SharedCartParticipantResponseDto],
  })
  participants: SharedCartParticipantResponseDto[];

  @ApiProperty({
    description: '等待允許加入的請求；待允許時為空',
    type: [SharedCartRequestResponseDto],
  })
  requests: SharedCartRequestResponseDto[];

  @ApiProperty({
    description: '待允許時為空',
    type: [SharedCartItemResponseDto],
  })
  items: SharedCartItemResponseDto[];

  @ApiProperty({
    description:
      '可計價品項的 amount 合計，四捨五入到整數；不含優惠券與貓罐頭折抵。待允許或沒有品項時為 0.00',
  })
  subtotal: string;

  @ApiProperty({
    description: 'unitPrice、amount 與 subtotal 的幣別；來自門市設定',
  })
  priceCurrency: string;

  @ApiProperty({
    description:
      '以 joinSharedCart 的 accessToken 送出，訂閱這個裝置已加入與待允許的單的 sharedCartUpdated；2 小時後失效，之後的回應會換發新的',
  })
  socketToken: string;
}

class SharedCartRejectedItemDto extends OrderItemUnavailableDto {
  @ApiProperty({ description: '在請求 items 中的位置（從 0 起算）' })
  index: number;
}

export class SharedCartAddItemsResponseDto extends SharedCartResponseDto {
  @ApiProperty({
    description:
      '帶 carryOver 時沒有加入的品項；其餘品項照常加入（限購以這次帶入的各列合計，先到的列優先）。沒帶 carryOver 時任一品項點不了就整批拒絕，所以永遠是空陣列',
    type: [SharedCartRejectedItemDto],
  })
  rejected: SharedCartRejectedItemDto[];
}
