import { ApiProperty } from '@nestjs/swagger';

import { IsOptional, Matches } from 'class-validator';

import {
  PAYMENT_MERCHANT_SOURCES,
  PAYMENT_RESOLUTION_REASONS,
  type PaymentMerchantSource,
  type PaymentResolutionReason,
} from '../payment-resolution.js';

export const ECPAY_MERCHANT_KINDS = ['payment', 'invoice'] as const;
export type EcpayMerchantKind = (typeof ECPAY_MERCHANT_KINDS)[number];

export class UpdateEcpayMerchantDto {
  // https://developers.ecpay.com.tw/?p=2862
  @Matches(/^[A-Za-z0-9]{1,10}$/)
  merchantId: string;

  // 發票與站內付以 HashKey／HashIV 做 AES-128-CBC 的金鑰與 IV，必須是 16 bytes
  @Matches(/^[A-Za-z0-9]{16}$/)
  hashKey: string;

  @Matches(/^[A-Za-z0-9]{16}$/)
  hashIv: string;

  // https://developers.ecpay.com.tw/2894/
  @ApiProperty({
    required: false,
    description:
      '金流特店的商家檢查碼，查信用卡關帳狀態用；沒帶就沿用原本的，都沒有就不查、直接送退刷',
  })
  @IsOptional()
  @Matches(/^\d{1,10}$/)
  creditCheckCode?: string;
}

export class EcpayMerchantStatusDto {
  configured: boolean;

  @ApiProperty({ type: String, nullable: true })
  merchantId: string | null;
}

export class EcpayPaymentMerchantStatusDto extends EcpayMerchantStatusDto {
  creditCheckCodeConfigured: boolean;
}

export class PaymentResolutionDto {
  @ApiProperty({
    enum: PAYMENT_MERCHANT_SOURCES,
    enumName: 'PaymentMerchantSource',
    nullable: true,
    description: 'null 表示這間門市不能線上付款',
  })
  source: PaymentMerchantSource | null;

  @ApiProperty({
    enum: PAYMENT_RESOLUTION_REASONS,
    enumName: 'PaymentResolutionReason',
    required: false,
  })
  reason?: PaymentResolutionReason;
}

export class EcpayMerchantsResponseDto {
  payment: EcpayPaymentMerchantStatusDto;
  invoice: EcpayMerchantStatusDto;
  paymentResolution: PaymentResolutionDto;
}
