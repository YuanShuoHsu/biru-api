// https://developers.ecpay.com.tw/17229/

export interface GetIssueListEcpayEncryptedResponseDto {
  Data: GetIssueListEcpayDecryptedResponseDto | string;
  TransCode: number;
  TransMsg: string;
}

export interface GetIssueListEcpayInvoice {
  IIS_Create_Date: string;
  IIS_Invalid_Status: string;
  IIS_Issue_Status: string;
  IIS_Number: string;
  IIS_Relate_Number: string;
  IIS_Sales_Amount: number;
}

export interface GetIssueListEcpayDecryptedResponseDto {
  InvoiceData: GetIssueListEcpayInvoice[] | null;
  RtnCode: number;
  RtnMsg: string;
  TotalCount: number;
}
