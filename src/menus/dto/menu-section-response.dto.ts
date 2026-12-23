import { ApiProperty } from '@nestjs/swagger';

export class MenuSectionResponseDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  menuId: string;

  @ApiProperty({
    description: '工作站；null 時沿用上層分類',
    nullable: true,
    type: String,
  })
  kitchenStationId: string | null;

  @ApiProperty()
  catalogSectionId: string;

  @ApiProperty({ description: '在本店點餐菜單隱藏這個分類與其下所有品項' })
  hidden: boolean;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}
