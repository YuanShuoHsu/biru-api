import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import {
  IsISO8601,
  IsOptional,
  IsRFC3339,
  IsString,
  MaxLength,
} from 'class-validator';

import { orderErrorCodes, type OrderErrorCode } from '../order-errors.js';
import { type StaffMealBlocker, staffMealBlockers } from '../staff-meals.js';

import { ExpectedPointsDto } from './expected-points.dto.js';
import { OrderItemPromotionSnapshotDto } from './order-response.dto.js';

export class OrderQuoteDto extends PickType(ExpectedPointsDto, [
  'items',
  'mode',
] as const) {
  @ApiPropertyOptional({
    description:
      '點餐平板核銷會員條碼取得的授權：以該會員的身分計價，和送單時相同。只能在取得它的平板使用，items 與 mode 須與核銷時相同',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  memberGrantId?: string;

  @ApiPropertyOptional({
    description:
      '自取的取餐時間（ISO 8601）；員工免費額度只限當天，不帶時當作今天取餐',
  })
  @IsOptional()
  @IsRFC3339()
  @IsISO8601({ strict: true })
  pickupTime?: string;
}

export class OrderItemUnavailableDto {
  @ApiProperty({
    description: '與送單時會回的錯誤代碼相同',
    enum: orderErrorCodes,
    enumName: 'OrderErrorCode',
  })
  code: OrderErrorCode;

  @ApiProperty({ description: '依請求語系翻譯的原因' })
  message: string;
}

export class OrderItemPriceDto {
  @ApiProperty({
    description:
      '每份單價，含客製選項、加購、套餐加價與自備杯折抵；品項或選項目前無法點選（自取以外的模式含現在不在供應時段）時為 null，送單會被拒絕。限購等跨品項的檢查在送單時才做，所以不是 null 也可能被拒絕',
    nullable: true,
    type: String,
  })
  unitPrice: string | null;

  @ApiProperty({
    description:
      'unitPrice × quantity，扣掉寄杯與餐券抵的金額；unitPrice 為 null 時為 null',
    nullable: true,
    type: String,
  })
  amount: string | null;

  @ApiProperty({
    description:
      '已算進 unitPrice 的自動促銷，用寄杯與餐券的份數不套用；沒有套用時為空陣列，unitPrice 為 null 時為 null',
    nullable: true,
    type: [OrderItemPromotionSnapshotDto],
  })
  promotions: OrderItemPromotionSnapshotDto[] | null;

  @ApiProperty({
    description:
      'unitPrice 為 null 時，依請求語系的品項名稱；停售而不在菜單裡的品項也有。能計價或品項已刪除時為 null',
    nullable: true,
    type: String,
  })
  menuItemName: string | null;

  @ApiProperty({
    description: 'unitPrice 為 null 的原因；能計價時為 null',
    nullable: true,
    type: OrderItemUnavailableDto,
  })
  unavailable: OrderItemUnavailableDto | null;
}

export class OrderQuoteItemDto extends OrderItemPriceDto {
  @ApiProperty({
    description:
      '用寄杯與餐券抵掉的金額；amount 已扣除。unitPrice 為 null 時為 null',
    nullable: true,
    type: String,
  })
  prepaidDiscount: string | null;

  @ApiProperty({
    description:
      '用員工免費額度抵掉的金額；amount 已扣除。unitPrice 為 null 時為 null',
    nullable: true,
    type: String,
  })
  staffMealDiscount: string | null;
}

export class OrderQuoteResponseDto {
  @ApiProperty({
    description: '順序與請求的 items 相同',
    type: [OrderQuoteItemDto],
  })
  items: OrderQuoteItemDto[];

  @ApiProperty({
    description:
      '用寄杯與餐券的品項自備杯、要從 subtotal 再折的金額；不含已從 unitPrice 折掉的自備杯折抵，也不考慮優惠券',
  })
  ownCupDiscount: string;

  @ApiProperty({
    description:
      '這張單折不掉、餐點可取時改發 5 元優惠券的自備杯杯數；不考慮優惠券',
  })
  ownCupCouponQuantity: number;

  @ApiProperty({
    description:
      '員工在自己門市有排班當天的 85 折金額；使用優惠碼時不折。不是員工、當天沒有排班或沒有折到時為 null',
    nullable: true,
    type: String,
  })
  staffDiscount: string | null;

  @ApiProperty({
    description:
      '有品項可以用員工免費額度，但缺這個條件所以沒有套用：twoFactorRequired 要用兩步驟驗證或通行金鑰重新登入，mealSignatureRequired 要先同意以電子方式簽署就食名單。其他情形為 null',
    enum: staffMealBlockers,
    enumName: 'StaffMealBlocker',
    nullable: true,
  })
  staffMealBlockedBy: StaffMealBlocker | null;

  @ApiProperty({
    description:
      '可計價品項的 amount 合計，四捨五入到整數；不含優惠券與貓罐頭折抵',
  })
  subtotal: string;

  @ApiProperty({
    description:
      '不用優惠券與貓罐頭時的應付金額：subtotal 扣掉 ownCupDiscount 與 staffDiscount',
  })
  total: string;
}
