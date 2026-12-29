import { ApiProperty } from '@nestjs/swagger';

import { Matches } from 'class-validator';

export class PartnerReportQueryDto {
  @ApiProperty({ description: 'YYYY-MM', example: '2026-12' })
  @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/)
  month: string;
}

class PartnerResultsDto {
  @ApiProperty({ description: '已出餐且未全額退款的合作碼訂單數' })
  orders: number;
  @ApiProperty({ description: '其中的新客訂單數' })
  newCustomers: number;
  @ApiProperty({ description: '含稅實收，已扣折扣與退款' })
  revenue: string;
  @ApiProperty({ description: '分潤，新台幣元' })
  commission: number;
}

export class PartnerStoreResultsDto extends PartnerResultsDto {
  @ApiProperty() organizationId: string;
  @ApiProperty() organizationName: string;
}

export class PartnerReportRowDto extends PartnerResultsDto {
  @ApiProperty() partnerId: string;
  @ApiProperty() partnerName: string;
  @ApiProperty({ description: '合作連結被打開的次數，只供參考' })
  clicks: number;
  @ApiProperty({ description: '從合作連結領券的會員數' })
  claims: number;
  @ApiProperty({ description: '不符合資格而用不了合作碼的會員數' })
  refusals: number;
  @ApiProperty({ type: [PartnerStoreResultsDto] })
  stores: PartnerStoreResultsDto[];
}

export class PartnerReportDto {
  @ApiProperty() month: string;
  @ApiProperty({ type: [PartnerReportRowDto] })
  partners: PartnerReportRowDto[];
}

export class PartnerStoreReportRowDto extends PartnerResultsDto {
  @ApiProperty() partnerId: string;
  @ApiProperty() partnerName: string;
}

export class PartnerStoreReportDto {
  @ApiProperty() month: string;
  @ApiProperty({
    description: '這個月在本店有訂單的合作對象',
    type: [PartnerStoreReportRowDto],
  })
  partners: PartnerStoreReportRowDto[];
}
