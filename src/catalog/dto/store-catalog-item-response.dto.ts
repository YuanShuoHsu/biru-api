import { ApiProperty, PickType } from '@nestjs/swagger';

import { LocalizedTextDto } from '../../common/dto/localized-text.dto.js';
import type { LocalizedText } from '../../db/schema/enums.js';
import { MenuLabelsDto } from '../../menus/dto/menu-labels.dto.js';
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

export class StoreCatalogItemListingResponseDto extends StoreCatalogListingResponseDto {
  @ApiProperty({
    description: '由本店這個品項的食譜推算',
    type: MenuLabelsDto,
  })
  labels: MenuLabelsDto;

  @ApiProperty({
    description:
      '本店的促銷價高於原價，前台顯示與下單都不套用；品牌調降建議售價後會發生',
  })
  promoPriceIgnored: boolean;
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
    'suitableForDiet',
    'discontinued',
    'sortOrder',
    'createdAt',
    'updatedAt',
  ],
) {
  @ApiProperty({ type: LocalizedTextDto, nullable: true })
  catalogSectionName: LocalizedText | null;

  @ApiProperty({
    description:
      '品項的分類或其任一上層分類在本店隱藏，上架中也不會出現在點餐菜單',
  })
  catalogSectionHidden: boolean;

  @ApiProperty({
    description: '本店的上架列；null 代表本店沒有上架列',
    type: StoreCatalogItemListingResponseDto,
    nullable: true,
  })
  listing: StoreCatalogItemListingResponseDto | null;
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
