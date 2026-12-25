import {
  IsDefined,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';

import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';

import { CheckoutEcpayDto } from './checkout-ecpay.dto.js';

const EMBEDDED_SERVER_TYPES = ['Prod', 'Stage'] as const;

export type EmbeddedServerType = (typeof EMBEDDED_SERVER_TYPES)[number];

export class CreateEmbeddedTokenEcpayDto extends PickType(CheckoutEcpayDto, [
  'TradeDesc',
  'accessToken',
  'orderId',
  'returnUrl',
] as const) {}

// https://developers.ecpay.com.tw/9040/
export class CreateEmbeddedTokenEcpayResponseDto {
  @ApiProperty({ description: '交給綠界 Web SDK 建立付款畫面的廠商驗證碼' })
  token: string;

  @ApiProperty({ description: '驗證碼到期時間' })
  expiresAt: Date;

  @ApiProperty({ description: '這次付款嘗試的特店交易編號，建立交易時帶回' })
  merchantTradeNo: string;

  // https://developers.ecpay.com.tw/8998/
  @ApiProperty({
    description: '初始化綠界 Web SDK 的環境，也決定要載入哪個網域的 SDK',
    enum: EMBEDDED_SERVER_TYPES,
    enumName: 'EmbeddedServerType',
  })
  serverType: EmbeddedServerType;
}

// https://developers.ecpay.com.tw/9053/
export class CreateEmbeddedPaymentEcpayDto {
  @ApiProperty({ description: '取得驗證碼時回傳的特店交易編號' })
  @IsDefined()
  @IsNotEmpty()
  @IsString()
  @Length(1, 20)
  merchantTradeNo: string;

  @ApiProperty({ description: '綠界 Web SDK getPayToken 取得的付款代碼' })
  @IsDefined()
  @IsNotEmpty()
  @IsString()
  @Length(1, 64)
  payToken: string;

  @ApiPropertyOptional({ description: '建立訂單時取得；訪客訂單必帶' })
  @IsOptional()
  @IsString()
  accessToken?: string;
}

export class EmbeddedTwqrEcpayDto {
  @ApiProperty({ description: '電腦版顯示的 QR code 內容' })
  qrCode: string;

  @ApiProperty({ description: '手機版導向的付款頁' })
  redirectUrl: string;
}

export class CreateEmbeddedPaymentEcpayResponseDto {
  @ApiProperty({
    description: '信用卡 3D 驗證網址；整頁導向，不可放在 iframe',
    nullable: true,
    type: String,
  })
  threeDUrl: string | null;

  @ApiProperty({ nullable: true, type: EmbeddedTwqrEcpayDto })
  twqr: EmbeddedTwqrEcpayDto | null;

  @ApiProperty({
    description: '銀聯卡驗證網址；整頁導向，不可放在 iframe',
    nullable: true,
    type: String,
  })
  unionPayUrl: string | null;
}

class EmbeddedNotificationHeaderEcpayDto {
  @ApiProperty({ description: 'Unix timestamp' })
  Timestamp: number;
}

// https://developers.ecpay.com.tw/9058/
export class EmbeddedNotificationEcpayDto {
  @ApiProperty({ description: '特店編號' })
  MerchantID: string;

  @ApiProperty({ type: EmbeddedNotificationHeaderEcpayDto })
  RpHeader: EmbeddedNotificationHeaderEcpayDto;

  @ApiProperty({
    description: '1 為傳輸資料接收成功；付款結果看 Data 的 RtnCode',
  })
  TransCode: number;

  @ApiProperty({ description: '傳輸訊息' })
  TransMsg: string;

  @ApiProperty({ description: '以 HashKey／HashIV 做 AES 加密的付款結果 JSON' })
  Data: string;
}

// https://developers.ecpay.com.tw/15076/
export class EmbeddedResultEcpayDto {
  @ApiProperty({ description: 'JSON 字串，格式同付款結果通知' })
  ResultData: string;
}
