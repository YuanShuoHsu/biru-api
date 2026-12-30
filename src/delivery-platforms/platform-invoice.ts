import { isValidBusinessNumber } from '../common/utils/business-number.js';
import { CARRIER_NUM_PATTERNS } from '../orders/dto/create-order.dto.js';

import type { DeliveryPlatformOrder } from './delivery-platform-order.js';

type Input = Partial<
  Record<
    | 'businessName'
    | 'businessNumber'
    | 'certificate'
    | 'donateCode'
    | 'email'
    | 'mobileBarcode',
    string | null
  >
>;

// 平台轉來的格式不對時改開紙本，綠界才不會退件而整張開不出來
export const toPlatformInvoice = ({
  businessName,
  businessNumber,
  certificate,
  donateCode,
  email,
  mobileBarcode,
}: Input): DeliveryPlatformOrder['invoice'] => {
  if (businessNumber && isValidBusinessNumber(businessNumber))
    return {
      customerIdentifier: businessNumber,
      customerName: businessName,
      email,
      type: 'company',
    };

  if (donateCode && /^\d{3,7}$/.test(donateCode))
    return { donateCode, email, type: 'donate' };

  for (const [carrierType, carrierNum] of [
    ['mobile', mobileBarcode],
    ['certificate', certificate],
  ] as const)
    if (carrierNum && CARRIER_NUM_PATTERNS[carrierType].test(carrierNum))
      return { carrierNum, carrierType, email, type: 'personal' };

  return { email, type: 'personal' };
};
