import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateMenuItemAddOnDto {
  @ApiPropertyOptional({ description: 'Add-on menu item ID' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  addOnMenuItemId?: string;

  @ApiPropertyOptional({ description: 'Add-on menu section ID' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  addOnMenuSectionId?: string;
}
