import { PickType } from '@nestjs/swagger';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

export class IngredientPriceHistoryQueryDto extends PickType(
  PaginationQueryDto,
  ['limit', 'offset'] as const,
) {}
