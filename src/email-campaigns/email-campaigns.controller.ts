import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';
import { AdminGuard } from '../common/guards/admin.guard.js';

import {
  EmailCampaignAudienceDto,
  EmailCampaignListResponseDto,
  EmailCampaignResponseDto,
  SaveEmailCampaignDto,
  SendEmailCampaignDto,
  TestEmailCampaignDto,
} from './dto/email-campaign.dto.js';
import { EmailCampaignsService } from './email-campaigns.service.js';

@ApiTags('email-campaigns')
@UseGuards(AdminGuard)
@Controller('email-campaigns')
export class EmailCampaignsController {
  constructor(private readonly emailCampaignsService: EmailCampaignsService) {}

  @Get()
  @ApiOperation({ summary: '查詢會員通知信列表' })
  @ApiOkResponse({ type: EmailCampaignListResponseDto })
  findAll(): Promise<EmailCampaignListResponseDto> {
    return this.emailCampaignsService.findAll();
  }

  @Get('audience')
  @ApiOperation({ summary: '查詢預計收件人數與寄完需要的天數' })
  @ApiOkResponse({ type: EmailCampaignAudienceDto })
  audience(): Promise<EmailCampaignAudienceDto> {
    return this.emailCampaignsService.audience();
  }

  @Post()
  @Audit('emailCampaign', { response: true })
  @ApiOperation({ summary: '建立會員通知信草稿' })
  @ApiCreatedResponse({ type: EmailCampaignResponseDto })
  create(
    @Body() dto: SaveEmailCampaignDto,
    @Session() { user }: UserSession,
  ): Promise<EmailCampaignResponseDto> {
    return this.emailCampaignsService.create(dto, user.id);
  }

  @Put(':emailCampaignId')
  @Audit('emailCampaign', { param: 'emailCampaignId' })
  @ApiOperation({ summary: '更新草稿' })
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  update(
    @Param('emailCampaignId') id: string,
    @Body() dto: SaveEmailCampaignDto,
  ): Promise<EmailCampaignResponseDto> {
    return this.emailCampaignsService.update(id, dto);
  }

  @Delete(':emailCampaignId')
  @Audit('emailCampaign', { param: 'emailCampaignId' })
  @ApiOperation({ summary: '刪除草稿' })
  remove(@Param('emailCampaignId') id: string): Promise<void> {
    return this.emailCampaignsService.remove(id);
  }

  @Post(':emailCampaignId/test')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '寄一封測試信給自己' })
  @ApiNoContentResponse()
  sendTest(
    @Param('emailCampaignId') id: string,
    @Body() { lang }: TestEmailCampaignDto,
    @Session() { user }: UserSession,
  ): Promise<void> {
    return this.emailCampaignsService.sendTest(id, user, lang);
  }

  @Post(':emailCampaignId/send')
  @HttpCode(HttpStatus.OK)
  @Audit('emailCampaign', { param: 'emailCampaignId' })
  @ApiOperation({ summary: '立即寄出或排程，寄給所有訂閱會員' })
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  send(
    @Param('emailCampaignId') id: string,
    @Body() { scheduledAt }: SendEmailCampaignDto,
  ): Promise<EmailCampaignResponseDto> {
    return this.emailCampaignsService.send(id, scheduledAt);
  }

  @Post(':emailCampaignId/cancel')
  @HttpCode(HttpStatus.OK)
  @Audit('emailCampaign', { param: 'emailCampaignId' })
  @ApiOperation({ summary: '取消排程（退回草稿）或停止寄送' })
  @ApiOkResponse({ type: EmailCampaignResponseDto })
  cancel(
    @Param('emailCampaignId') id: string,
  ): Promise<EmailCampaignResponseDto> {
    return this.emailCampaignsService.cancel(id);
  }
}
