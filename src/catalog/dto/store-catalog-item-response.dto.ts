import { ApiProperty, PickType } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { OfferResponseDto } from '../../menus/dto/offer-response.dto.js';

import { CatalogItemResponseDto } from './catalog-item-response.dto.js';

export class StoreCatalogListingResponseDto {
  @ApiProperty()
  menuItemId: string;

  @ApiProperty({
    description:
      '上架＝offer 的 availability 不是 Discontinued；只有上架列、沒有 offer 也算上架',
  })
  listed: boolean;

  @ApiProperty({ type: OfferResponseDto, nullable: true })
  offer: OfferResponseDto | null;
}

export class StoreCatalogItemResponseDto extends PickType(
  CatalogItemResponseDto,
  [
    'id',
    'ownerOrganizationId',
    'catalogSectionId',
    'name',
    'description',
    'imageUrl',
    'suggestedPrice',
    'priceSpecification',
    'discontinued',
    'sortOrder',
    'createdAt',
    'updatedAt',
  ],
) {
  @ApiProperty({ type: LocalizedTextDto, nullable: true })
  catalogSectionName: LocalizedText | null;

  @ApiProperty({
    description: '本店的上架列；null 代表本店沒有上架列',
    type: StoreCatalogListingResponseDto,
    nullable: true,
  })
  listing: StoreCatalogListingResponseDto | null;
}

export class StoreCatalogItemListResponseDto {
  @ApiProperty({ type: [StoreCatalogItemResponseDto] })
  data: StoreCatalogItemResponseDto[];
  @ApiProperty() total: number;
}

export class CatalogItemListingResponseDto extends StoreCatalogListingResponseDto {
  @ApiProperty()
  organizationId: string;

  @ApiProperty()
  organizationSlug: string;

  @ApiProperty()
  organizationName: string;

  @ApiProperty()
  menuId: string;
}

export class CatalogItemListingListResponseDto {
  @ApiProperty({ type: [CatalogItemListingResponseDto] })
  data: CatalogItemListingResponseDto[];
  @ApiProperty() total: number;
}
