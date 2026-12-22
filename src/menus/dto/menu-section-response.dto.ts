import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';

export class MenuSectionResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  menuId: string;

  @ApiPropertyOptional()
  parentSectionId: string | null;

  @ApiProperty({
    type: LocalizedTextDto,
    nullable: true,
    description: '本店分類設定列沒有名稱，名稱在 catalogSectionId 的目錄分類',
  })
  name: LocalizedText | null;

  @ApiPropertyOptional({ type: LocalizedTextDto, nullable: true })
  description: LocalizedText | null;

  @ApiProperty({ type: String, nullable: true })
  imageUrl: string | null;

  @ApiProperty({
    description:
      '工作單印表機；null 時沿用上層分類，最上層也沒設就印到預設工作單印表機',
    nullable: true,
    type: String,
  })
  orderTicketPrinterId: string | null;

  @ApiProperty({
    description: '工作站；null 時沿用上層分類',
    nullable: true,
    type: String,
  })
  kitchenStationId: string | null;

  @ApiProperty({ nullable: true, type: String })
  catalogSectionId: string | null;

  @ApiProperty({ description: '在本店點餐菜單隱藏這個分類與其下所有品項' })
  hidden: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class MenuSectionListResponseDto {
  @ApiProperty({ type: [MenuSectionResponseDto] })
  data: MenuSectionResponseDto[];
  @ApiProperty() total: number;
}
