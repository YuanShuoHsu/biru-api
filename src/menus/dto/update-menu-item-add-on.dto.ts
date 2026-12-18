import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class UpdateMenuItemAddOnDto {
  @ApiPropertyOptional({ description: 'Add-on menu item ID', nullable: true })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  addOnMenuItemId?: string | null;

  @ApiPropertyOptional({
    description: 'Add-on menu section ID',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  addOnMenuSectionId?: string | null;
}
