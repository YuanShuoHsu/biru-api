// https://developers.ecpay.com.tw/22086/

export interface InvalidAllowanceEcpayDecryptedRequestDto {
  AllowanceNo: string;
  InvoiceNo: string;
  MerchantID: string;
  Reason: string;
}

export interface InvalidAllowanceEcpayEncryptedResponseDto {
  Data: string;
  TransCode: number;
  TransMsg: string;
}

export interface InvalidAllowanceEcpayDecryptedResponseDto {
  IA_Invoice_No: string | null;
  RtnCode: number;
  RtnMsg: string;
}
