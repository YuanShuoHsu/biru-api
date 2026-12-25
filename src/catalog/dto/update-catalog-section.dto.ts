import { PartialType } from '@nestjs/swagger';

import {
  CreateCatalogSectionDto,
  CreateStoreCatalogSectionDto,
} from './create-catalog-section.dto.js';

export class UpdateCatalogSectionDto extends PartialType(
  CreateCatalogSectionDto,
  { skipNullProperties: false },
) {}

export class UpdateStoreCatalogSectionDto extends PartialType(
  CreateStoreCatalogSectionDto,
  { skipNullProperties: false },
) {}
