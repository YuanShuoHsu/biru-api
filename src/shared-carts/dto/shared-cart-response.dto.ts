import { ApiProperty } from '@nestjs/swagger';

import { orderModeEnum, type OrderMode } from '../../db/schema/orders.js';
import {
  sharedCartAvatarEnum,
  sharedCartParticipantStatusEnum,
  type SharedCartAvatar,
  type SharedCartParticipantStatus,
} from '../../db/schema/shared-carts.js';
import { CreateOrderItemDto } from '../../orders/dto/create-order.dto.js';
import { orderErrorCodes } from '../../orders/order-errors.js';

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
}

export type SharedCartItemUnavailableCode = (typeof orderErrorCodes)[number];

class SharedCartItemUnavailableDto {
  @ApiProperty({
    description: '與送單時會回的錯誤代碼相同',
    enum: orderErrorCodes,
    enumName: 'OrderErrorCode',
  })
  code: SharedCartItemUnavailableCode;

  @ApiProperty({ description: '依請求語系翻譯的原因' })
  message: string;
}

class SharedCartItemResponseDto extends CreateOrderItemDto {
  id: string;
  participantId: string;

  @ApiProperty({
    description:
      '每份單價，含客製選項、加購與自備杯折抵；品項或選項目前無法點選（自取以外的模式含現在不在供應時段）時為 null，送單會被拒絕。限購等跨品項的檢查在送單時才做，所以不是 null 也可能被拒絕',
    nullable: true,
    type: String,
  })
  unitPrice: string | null;

  @ApiProperty({
    description: 'unitPrice × quantity；unitPrice 為 null 時為 null',
    nullable: true,
    type: String,
  })
  amount: string | null;

  @ApiProperty({
    description: 'unitPrice 為 null 的原因；能計價時為 null',
    nullable: true,
    type: SharedCartItemUnavailableDto,
  })
  unavailable: SharedCartItemUnavailableDto | null;
}

class SharedCartOutgoingRequestDto {
  requestedAt: Date;
  expiresAt: Date;
}

class SharedCartCheckoutDto {
  participantId: string;
  lockedUntil: Date;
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
      '可計價品項的 amount 合計，四捨五入到整數；不含優惠券與點數折抵。待允許或沒有品項時為 0.00',
  })
  subtotal: string;

  @ApiProperty({
    description: 'unitPrice、amount 與 subtotal 的幣別；來自店家設定',
  })
  priceCurrency: string;

  @ApiProperty({
    description:
      '以 joinSharedCart 的 accessToken 送出，訂閱這個裝置已加入與待允許的單的 sharedCartUpdated；2 小時後失效，之後的回應會換發新的',
  })
  socketToken: string;
}

class SharedCartRejectedItemDto extends SharedCartItemUnavailableDto {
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
