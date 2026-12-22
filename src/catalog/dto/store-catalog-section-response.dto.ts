import { ApiProperty } from '@nestjs/swagger';

import { CatalogSectionResponseDto } from './catalog-section-response.dto.js';

export class StoreCatalogSectionSettingsDto {
  @ApiProperty({ description: '在本店點餐菜單隱藏這個分類與其下所有品項' })
  hidden: boolean;

  @ApiProperty({
    description: '本店指定的工作單印表機；null 時沿用上層分類',
    nullable: true,
    type: String,
  })
  orderTicketPrinterId: string | null;

  @ApiProperty({
    description: '本店指定的工作站；null 時沿用上層分類',
    nullable: true,
    type: String,
  })
  kitchenStationId: string | null;
}

export class StoreCatalogSectionResponseDto extends CatalogSectionResponseDto {
  @ApiProperty({
    description: '本店設定；還沒設定過時是預設值',
    type: StoreCatalogSectionSettingsDto,
  })
  settings: StoreCatalogSectionSettingsDto;
}

export class StoreCatalogSectionListResponseDto {
  @ApiProperty({ type: [StoreCatalogSectionResponseDto] })
  data: StoreCatalogSectionResponseDto[];
  @ApiProperty() total: number;
}
