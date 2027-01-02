import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';

import { PrintJobDto } from '../../printers/dto/printer.dto.js';

import {
  type VoidBlocker,
  voidBlockers,
} from '../../ecpay/utils/refund-plan.js';
import { type CashCollector, cashCollectors } from '../payment-availability.js';

import {
  ecpayIntegrationEnum,
  type EcpayIntegration,
} from '../../db/schema/ecpay-payment-attempts.js';
import {
  invoiceCarrierTypeEnum,
  invoiceStatusEnum,
  invoiceTypeEnum,
  paymentStatusEnum,
  type InvoiceCarrierType,
  type InvoiceStatus,
  type InvoiceType,
  type PaymentStatus,
} from '../../db/schema/invoices.js';
import {
  cupSealEnum,
  cupSizeEnum,
  servingTemperatureLevelEnum,
  staffBenefitEnum,
  sweetnessLevelEnum,
  type CupSeal,
  type CupSize,
  type ServingTemperatureLevel,
  type StaffBenefit,
  type SweetnessLevel,
} from '../../db/schema/enums.js';
import {
  orderModeEnum,
  orderStatusEnum,
  paymentMethodEnum,
  type OrderMode,
  type OrderStatus,
  type PaymentMethod,
} from '../../db/schema/orders.js';
import {
  ecpayAttemptRefundReasonEnum,
  type EcpayAttemptRefundReason,
} from '../../db/schema/ecpay-payment-attempts.js';
import {
  sharedCartAvatarEnum,
  type SharedCartAvatar,
} from '../../db/schema/shared-carts.js';

class OrderItemModifierSnapshotDto {
  @ApiProperty() modifierGroupId: string;
  @ApiProperty() modifierGroupName: string;
  @ApiProperty() modifierId: string;
  @ApiProperty() modifierName: string;
  @ApiPropertyOptional() priceAdjustment?: string | null;
  @ApiPropertyOptional({
    description: '顧客自備杯',
  })
  customerProvidedCup?: boolean;
  @ApiPropertyOptional({
    description: '這個選項指定的杯型',
    enum: cupSizeEnum.enumValues,
    enumName: 'CupSize',
  })
  cupSize?: CupSize;
  @ApiPropertyOptional({
    description: '這個選項指定的封口',
    enum: cupSealEnum.enumValues,
    enumName: 'CupSeal',
  })
  cupSeal?: CupSeal;
}

class OrderItemAddOnSnapshotDto {
  @ApiProperty() menuItemId: string;
  @ApiProperty() menuItemName: string;
  @ApiProperty({
    description:
      '加購為品項單價，不含 modifiers；套餐選項（有 comboGroupId）為實際加收的金額，已含 modifiers，自備杯折抵可能使它小於 0',
  })
  unitPrice: string;
  @ApiPropertyOptional({ description: '套餐群組 id；加購時不帶' })
  comboGroupId?: string;
  @ApiPropertyOptional({ description: '下單時的套餐群組名稱；加購時不帶' })
  comboGroupName?: string;
  @ApiPropertyOptional({
    description: '套餐選項下單時的單點價，不含促銷；加購時不帶',
  })
  listPrice?: string;
  @ApiProperty({ type: [OrderItemModifierSnapshotDto] })
  modifiers: OrderItemModifierSnapshotDto[];
  @ApiPropertyOptional({
    description: '選擇的溫度細項；品項不分冷熱時為 null',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
  })
  servingTemperatureLevel?: ServingTemperatureLevel | null;
  @ApiPropertyOptional({
    description: '甜度；可調為顧客所選、固定為品項設定，不適用時為 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
  })
  sweetnessLevel?: SweetnessLevel | null;
  @ApiPropertyOptional({
    description: '下單時決定的封口；內用、自備杯或不分冷熱時不帶',
    enum: cupSealEnum.enumValues,
    enumName: 'CupSeal',
  })
  cupSeal?: CupSeal;
}

export class OrderItemPromotionSnapshotDto {
  @ApiProperty() promotionId: string;
  @ApiProperty({ description: '下單時的促銷名稱' }) promotionName: string;
  @ApiProperty({ description: '折到的品項；可能是這行的某個加購' })
  menuItemId: string;
  @ApiProperty({
    description: '每份比沒有這個促銷時少收的金額，已從 unitPrice 扣掉',
  })
  discount: string;
}

export class OrderItemResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() orderId: string;
  @ApiProperty() menuItemId: string;
  @ApiProperty() menuItemName: string;
  @ApiProperty() unitPrice: string;
  @ApiPropertyOptional({
    description:
      '用寄杯與餐券抵掉的品項單價，不含在 unitPrice 裡；沒有用券時為 null',
  })
  prepaidUnitPrice?: string | null;
  @ApiPropertyOptional({
    description: '用員工免費額度的品項是員工餐或飲料；沒有用時為 null',
    enum: staffBenefitEnum.enumValues,
    enumName: 'StaffBenefit',
  })
  staffBenefit?: StaffBenefit | null;
  @ApiPropertyOptional({
    description:
      '用員工免費額度抵掉的每份時價，不含在 unitPrice 裡；沒有用時為 null',
  })
  staffBenefitUnitPrice?: string | null;
  @ApiPropertyOptional({
    description: '自動套用的促銷；沒有套用時為 null',
    type: [OrderItemPromotionSnapshotDto],
  })
  promotions?: OrderItemPromotionSnapshotDto[] | null;
  @ApiPropertyOptional() priceCurrency?: string | null;
  @ApiProperty() orderQuantity: number;
  @ApiPropertyOptional({
    description: '選擇的溫度細項；品項不分冷熱時為 null',
    enum: servingTemperatureLevelEnum.enumValues,
    enumName: 'ServingTemperatureLevel',
  })
  servingTemperatureLevel?: ServingTemperatureLevel | null;
  @ApiPropertyOptional({
    description: '甜度；可調為顧客所選、固定為品項設定，不適用時為 null',
    enum: sweetnessLevelEnum.enumValues,
    enumName: 'SweetnessLevel',
  })
  sweetnessLevel?: SweetnessLevel | null;
  @ApiPropertyOptional({
    description: '下單時決定的封口；內用、自備杯或不分冷熱時為 null',
    enum: cupSealEnum.enumValues,
    enumName: 'CupSeal',
  })
  cupSeal?: CupSeal | null;
  @ApiPropertyOptional({ type: [OrderItemModifierSnapshotDto] })
  modifiers?: OrderItemModifierSnapshotDto[] | null;
  @ApiPropertyOptional({ type: [OrderItemAddOnSnapshotDto] })
  addOns?: OrderItemAddOnSnapshotDto[] | null;
  @ApiPropertyOptional({
    description: '從共享點餐單送單時，點這個品項的參與者送單當下顯示的頭像',
    enum: sharedCartAvatarEnum.enumValues,
    enumName: 'SharedCartAvatar',
  })
  participantAvatar?: SharedCartAvatar | null;
  @ApiPropertyOptional({
    description: '從共享點餐單送單時，點這個品項的參與者送單當下顯示的暱稱',
  })
  participantNickname?: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

// https://schema.org/customer
class OrderCustomerDto {
  @ApiPropertyOptional() email?: string | null;
  @ApiProperty() name: string;
  @ApiPropertyOptional() remark?: string | null;
  @ApiPropertyOptional() telephone?: string | null;
}

// https://schema.org/Invoice
export class OrderInvoiceDto {
  @ApiProperty() id: string;
  @ApiProperty() orderId: string;
  @ApiProperty({ enum: invoiceTypeEnum.enumValues, enumName: 'InvoiceType' })
  type: InvoiceType;
  @ApiPropertyOptional({
    enum: invoiceCarrierTypeEnum.enumValues,
    enumName: 'InvoiceCarrierType',
  })
  carrierType?: InvoiceCarrierType | null;
  @ApiPropertyOptional() carrierNum?: string | null;
  @ApiPropertyOptional() email?: string | null;
  @ApiPropertyOptional() customerIdentifier?: string | null;
  @ApiPropertyOptional() customerName?: string | null;
  @ApiPropertyOptional() customerAddr?: string | null;
  @ApiPropertyOptional() donateCode?: string | null;
  @ApiProperty({
    enum: paymentStatusEnum.enumValues,
    enumName: 'InvoicePaymentStatus',
  })
  paymentStatus: PaymentStatus;
  @ApiProperty({
    enum: invoiceStatusEnum.enumValues,
    enumName: 'InvoiceStatus',
  })
  status: InvoiceStatus;
  @ApiPropertyOptional() invoiceNumber?: string | null;
  @ApiPropertyOptional() invoiceDate?: Date | null;
  @ApiPropertyOptional() randomNumber?: string | null;
  @ApiPropertyOptional() printedAt?: Date | null;
  @ApiProperty({ description: '已重設列印的次數' })
  printResetCount: number;
  @ApiPropertyOptional({
    description:
      '送往發票印表機、尚未結案的列印工作，或因綠界端已作廢而取消的列印工作',
    nullable: true,
    type: PrintJobDto,
  })
  printJob?: PrintJobDto | null;
  @ApiPropertyOptional({
    description: '已開立的發票不能作廢的原因；只有後台的訂單會帶',
    enum: voidBlockers,
    nullable: true,
  })
  voidBlocker?: VoidBlocker | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class OrderResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() sellerId: string;
  @ApiPropertyOptional() userId?: string | null;
  @ApiProperty({
    description: '門市開幕前由店員或店內平板試點的訂單；不算會員消費',
  })
  isTrial: boolean;
  @ApiProperty({ enum: orderModeEnum.enumValues }) mode: OrderMode;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ type: OrderCustomerDto }) customer: OrderCustomerDto;
  @ApiProperty({ enum: paymentMethodEnum.enumValues })
  paymentMethod: PaymentMethod;
  @ApiPropertyOptional() paymentMethodId?: string | null;
  @ApiProperty({ enum: orderStatusEnum.enumValues }) orderStatus: OrderStatus;
  @ApiPropertyOptional() confirmationNumber?: string | null;
  @ApiProperty() orderDate: Date;
  @ApiPropertyOptional() paymentDate?: Date | null;
  @ApiPropertyOptional() paymentDueDate?: Date | null;
  @ApiPropertyOptional() tradeNo?: string | null;
  @ApiPropertyOptional() partySize?: number | null;
  @ApiPropertyOptional() pickupTime?: Date | null;
  @ApiPropertyOptional({
    description:
      '付款時排定的開始製作時間：預約單為取餐時間減去預估製作分鐘數，且至少提前自取前置時間；付款時已過或不是預約單則為付款時間。未付款，或此欄位上線時已取消或轉異常的訂單為 null',
  })
  fireAt?: Date | null;
  @ApiPropertyOptional({
    description: '實際開始製作的時間；還沒開始製作為 null',
  })
  firedAt?: Date | null;
  @ApiPropertyOptional() tableNumber?: number | null;
  @ApiPropertyOptional({
    description: '購買寄杯與餐券的訂單所買的方案；一般訂單為 null',
  })
  prepaidPlanId?: string | null;
  @ApiPropertyOptional() discount?: string | null;
  @ApiPropertyOptional() discountCode?: string | null;
  @ApiPropertyOptional() discountCurrency?: string | null;
  @ApiPropertyOptional({
    description:
      'discount 裡，用寄杯與餐券的品項自備杯而折的金額；沒有時為 null',
  })
  ownCupDiscount?: string | null;
  @ApiProperty() subtotal: string;
  @ApiProperty() total: string;
  @ApiPropertyOptional({ type: OrderInvoiceDto })
  invoice?: OrderInvoiceDto | null;
  @ApiProperty({ type: [OrderItemResponseDto] }) items: OrderItemResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class ReturnedPaymentDto {
  @ApiProperty() amount: string;
  @ApiProperty({
    description:
      'duplicate：重複付款（餐點已付款，或已在共享點餐重新下單）；cancelled：付款時訂單已取消；amountMismatch：付款金額與訂單不符',
    enum: ecpayAttemptRefundReasonEnum.enumValues,
    enumName: 'EcpayAttemptRefundReason',
  })
  reason: EcpayAttemptRefundReason;
  @ApiPropertyOptional({
    description: '退回完成的時間；還在退回時為 null',
  })
  refundedAt?: Date | null;
}

export class OrderReceiptResponseDto extends OmitType(OrderResponseDto, [
  'customer',
  'sellerId',
  'userId',
] as const) {
  @ApiProperty({
    description:
      '下單者可以自行取消到什麼時候：線上付款還沒付時為付款期限，已付款的預約自取為開始製作前；不能自行取消（付款方式不能自動退款、已過截止時間、已開始製作、有退款紀錄，或查詢者不是下單者）時為 null',
    nullable: true,
    type: Date,
  })
  cancellableUntil: Date | null;

  @ApiProperty({
    description: '由共享點餐送出；還沒付款時自行取消，品項會回到共享點餐',
  })
  isSharedCart: boolean;

  @ApiProperty({
    description: '下單者已自行取消，還在確認款項是否退回',
  })
  cancellationPending: boolean;

  @ApiProperty({
    description:
      '現金由誰收：cashDevice 為現金機台，staff 為店員（門市沒有登記現金機台）。不是付現，或門市的現金機台都停用時為 null',
    enum: cashCollectors,
    enumName: 'CashCollector',
    nullable: true,
  })
  cashCollector: CashCollector | null;

  @ApiProperty({
    description: '有還沒全部退款的自備杯飲品，顧客要把杯子交給店員',
  })
  customerProvidedCup: boolean;

  @ApiProperty({
    description:
      '這張單可得的貓罐頭，與實際入點同一算法；未付款訂單依每 50 元 1 個貓罐頭、已付款訂單依付款時的快照計算，並扣掉退款已收回的貓罐頭。訪客訂單、終止狀態（取消／異常／退貨）或貓罐頭啟用前付款的訂單為 null；平板訂單只有會員本人登入查詢時才有值',
    nullable: true,
    type: Number,
  })
  expectedPoints: number | null;

  @ApiProperty({
    description: '線上付款還沒付時的付款期限，逾時訂單自動取消；其他為 null',
    nullable: true,
    type: Date,
  })
  paymentDeadline: Date | null;

  @ApiProperty({
    description:
      '線上付款的串接方式：aio 整頁導向綠界付款頁，embedded 在完成頁顯示綠界的付款欄位；現金為 null',
    enum: ecpayIntegrationEnum.enumValues,
    enumName: 'EcpayIntegration',
    nullable: true,
  })
  paymentIntegration: EcpayIntegration | null;

  @ApiProperty({
    description: '已確認退出的退款總額；不含結果未明的退款與 returnedPayments',
  })
  refundedAmount: string;

  @ApiProperty({
    description: '收到但無法計入這張訂單、正在退回或已退回的付款',
    type: [ReturnedPaymentDto],
  })
  returnedPayments: ReturnedPaymentDto[];
}

export class CreateOrderResponseDto extends OrderReceiptResponseDto {
  @ApiProperty({
    description:
      '查詢此訂單、訂閱狀態與付款時帶上；訪客訂單沒有登入身分，只能靠它證明是下單者',
  })
  accessToken: string;
}

// https://schema.org/seller
class OrderSellerDto {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
  @ApiPropertyOptional() logo?: string | null;
  @ApiPropertyOptional() addressCountry?: string | null;
}

export class UserOrderResponseDto extends OrderReceiptResponseDto {
  @ApiProperty({ type: OrderSellerDto }) seller: OrderSellerDto;
}

export class UserOrderListResponseDto {
  @ApiProperty({ type: [UserOrderResponseDto] }) data: UserOrderResponseDto[];
  @ApiProperty() total: number;
}
