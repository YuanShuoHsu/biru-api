import { PartialType } from '@nestjs/swagger';

import { CreateCatalogItemComboGroupDto } from './create-catalog-item-combo-group.dto.js';

export class UpdateCatalogItemComboGroupDto extends PartialType(
  CreateCatalogItemComboGroupDto,
  { skipNullProperties: false },
) {}
