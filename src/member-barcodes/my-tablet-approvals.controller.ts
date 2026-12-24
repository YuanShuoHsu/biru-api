import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import {
  ApproveTabletApprovalDto,
  TabletApprovalResponseDto,
} from './dto/tablet-member-approval.dto.js';
import { TabletMemberApprovalsService } from './tablet-member-approvals.service.js';

@ApiTags('member-barcodes')
@Controller('users/me/tablet-approvals/:token')
export class MyTabletApprovalsController {
  constructor(
    private readonly approvalsService: TabletMemberApprovalsService,
  ) {}

  @Get()
  @ApiOkResponse({ type: TabletApprovalResponseDto })
  @ApiOperation({ summary: '會員在手機上查看平板等待核准的訂單內容' })
  find(
    @Session() session: UserSession,
    @Param('token') token: string,
  ): Promise<TabletApprovalResponseDto> {
    return this.approvalsService.find(session.user.id, token);
  }

  @Post()
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: '會員核准平板以自己的身分送出這筆訂單，只能用一次' })
  approve(
    @Session() session: UserSession,
    @Param('token') token: string,
    @Body() dto: ApproveTabletApprovalDto,
  ): Promise<void> {
    return this.approvalsService.approve(session.user.id, token, dto);
  }
}
