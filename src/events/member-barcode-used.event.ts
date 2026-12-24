export const MEMBER_BARCODE_USED_EVENT = 'memberBarcode.used';

export interface MemberBarcodeUsedEvent {
  nonce: string;
  organizationName: string;
  userId: string;
}
