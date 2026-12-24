import { ApiProperty } from '@nestjs/swagger';

export class CustomerSerialOrganizationDto {
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
}

export class MyCustomerSerialDto {
  @ApiProperty({
    description: 'null 為全品牌的序號',
    nullable: true,
    type: CustomerSerialOrganizationDto,
  })
  organization: CustomerSerialOrganizationDto | null;
  @ApiProperty({ description: '第幾位顧客' })
  serial: number;
  @ApiProperty() issuedAt: Date;
}
