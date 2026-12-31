// https://developers.ecpay.com.tw/7928/

export interface GetAllowanceListEcpayEncryptedResponseDto {
  Data: string;
  TransCode: number;
  TransMsg: string;
}

export interface GetAllowanceListEcpayAllowance {
  IA_Allow_No: string;
  IA_Date: string;
  IA_Invalid_Status: string;
  IA_Invoice_No: string;
  // 含稅總金額；IA_Total_Amount 是未稅
  IA_Total_Tax_Amount: number;
}

export interface GetAllowanceListEcpayDecryptedResponseDto {
  AllowanceInfo: GetAllowanceListEcpayAllowance[] | null;
  RtnCode: number;
  RtnMsg: string;
}
