import { PartialType } from '@nestjs/swagger';

import { CreateMemberTierDto } from './create-member-tier.dto.js';

export class UpdateMemberTierDto extends PartialType(CreateMemberTierDto, {
  skipNullProperties: false,
}) {}
