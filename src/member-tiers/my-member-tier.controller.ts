import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { MyMemberTierDto } from './dto/my-member-tier.dto.js';
import { MemberTiersService } from './member-tiers.service.js';

@ApiTags('member-tiers')
@Controller('users/me/member-tier')
export class MyMemberTierController {
  constructor(private readonly memberTiersService: MemberTiersService) {}

  @Get()
  @ApiOperation({ summary: '我的會員等級（最近 12 個月賺到的貓罐頭評定）' })
  getMine(@Session() session: UserSession): Promise<MyMemberTierDto> {
    return this.memberTiersService.getMine(session.user.id);
  }
}
