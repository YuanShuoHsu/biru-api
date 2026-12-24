import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  Redirect,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { hours, minutes, Throttle } from '@nestjs/throttler';
import {
  AllowAnonymous,
  Session,
  type UserSession,
} from '@thallesp/nestjs-better-auth';
import type { Request, Response } from 'express';

import { I18nLang } from 'nestjs-i18n';
import {
  ANONYMOUS_THROTTLER,
  HOURLY_THROTTLER,
} from '../common/constants/throttle.js';
import { Audit } from '../common/decorators/audit.decorator.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { toLanguage } from '../common/utils/language.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import {
  ApiQrCardLang,
  ApiQrCardPdf,
  qrCardPdfFile,
} from '../orders/qr-card-pdf.decorator.js';
import { ORDER_QR_SESSION_COOKIE } from '../orders/order-qr-token.js';
import { QrCardPdfService } from '../orders/qr-card-pdf.service.js';
import { QrCardPrintService } from '../orders/qr-card-print.service.js';
import { TABLET_DEVICE_COOKIE } from '../tablets/tablet-credentials.js';
import {
  type AuthenticatedTablet,
  CurrentTablet,
  RequireTablet,
} from '../tablets/tablet-device.guard.js';
import { TabletsService } from '../tablets/tablets.service.js';

import {
  CreateWaitlistTicketDto,
  StaffWaitlistTicketDto,
} from './dto/create-waitlist-ticket.dto.js';
import {
  NoShowWaitlistTicketDto,
  RejoinWaitlistDto,
  RejoinWaitlistResponseDto,
} from './dto/rejoin-waitlist.dto.js';
import {
  CalledWaitlistTicketDto,
  SeatWaitlistTicketsDto,
  SeatWaitlistTicketsResponseDto,
} from './dto/seat-waitlist-tickets.dto.js';
import {
  AdminWaitlistResponseDto,
  WaitlistErrorResponseDto,
  WaitlistStatusResponseDto,
  WaitlistTicketDetailResponseDto,
  WaitlistTicketListResponseDto,
  WaitlistTicketResponseDto,
} from './dto/waitlist-response.dto.js';
import {
  WaitlistStatsQueryDto,
  WaitlistStatsResponseDto,
} from './dto/waitlist-stats.dto.js';
import {
  WaitlistQrQueryDto,
  WaitlistQrSessionResponseDto,
  WaitlistQrTokenResponseDto,
} from './dto/waitlist-qr.dto.js';
import { WaitlistTicketPaginationQueryDto } from './dto/waitlist-ticket-pagination-query.dto.js';
import { WaitlistSettingsResponseDto } from './dto/waitlist-settings.dto.js';
import {
  STAFF_TRANSITION_STATUSES,
  type StaffTransitionStatus,
} from './waitlist-rules.js';
import {
  setWaitlistQrSessionCookie,
  WAITLIST_QR_SESSION_COOKIE,
} from './waitlist-qr-token.js';
import { WaitlistService } from './waitlist.service.js';

@AllowAnonymous()
@ApiTags('waitlist')
@ApiExtraModels(WaitlistErrorResponseDto)
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/waitlist')
export class WaitlistController {
  constructor(
    private readonly qrCardPdfService: QrCardPdfService,
    private readonly qrCardPrintService: QrCardPrintService,
    private readonly tabletsService: TabletsService,
    private readonly waitlistService: WaitlistService,
  ) {}

  @Get()
  @ApiOperation({ summary: '候位狀態（公開）' })
  status(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<WaitlistStatusResponseDto> {
    return this.waitlistService.getPublicStatus(organizationSlug);
  }

  @Get('qr')
  @Redirect()
  @ApiOperation({
    summary:
      '掃描門市現場候位 QR code：簽章換成短效 cookie 後轉回不帶簽章的候位頁',
  })
  async scanQr(
    @Param('organizationSlug') organizationSlug: string,
    @Query() { token }: WaitlistQrQueryDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const scanned = await this.waitlistService.scanQr(organizationSlug, token);
    if (scanned?.issued) setWaitlistQrSessionCookie(res, scanned.issued);

    return {
      statusCode: 303,
      url: `/waitlist/${encodeURIComponent(scanned?.slug || organizationSlug)}`,
    };
  }

  @Get('qr-session')
  @ApiOperation({ summary: '目前瀏覽器持有的門市現場取號資格' })
  findQrSession(
    @Param('organizationSlug') organizationSlug: string,
    @Req() req: Request,
  ): Promise<WaitlistQrSessionResponseDto> {
    return this.waitlistService.findQrSession(
      organizationSlug,
      req.cookies?.[WAITLIST_QR_SESSION_COOKIE],
    );
  }

  @Get('qr-token')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '產生門市現場候位 QR code 的簽章' })
  findQrToken(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<WaitlistQrTokenResponseDto> {
    return this.waitlistService.getQrToken(organizationSlug);
  }

  @Get('qr-pdf')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOperation({ summary: '下載門市現場候位 QR 卡片 PDF（A6）' })
  @ApiQrCardPdf()
  async qrPdf(
    @OrganizationId() organizationId: string,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    return qrCardPdfFile(
      await this.qrCardPdfService.waitlist(organizationId, toLanguage(lang)),
      'waitlist',
    );
  }

  @Post('qr-print')
  @HttpCode(204)
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiNoContentResponse()
  @ApiOperation({
    summary: '列印門市現場候位 QR 小單（58×90 mm，送到發票印表機）',
  })
  @ApiQrCardLang()
  qrPrint(
    @OrganizationId() organizationId: string,
    @I18nLang() lang: string,
  ): Promise<void> {
    return this.qrCardPrintService.enqueueWaitlist(
      organizationId,
      toLanguage(lang),
    );
  }

  @Post('tickets')
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiHeader({
    description: '同一次取號重試請帶同一把鍵，重送會回傳既有號碼牌',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({
    summary:
      '取號（須先掃描門市現場候位 QR code，或由該門市的候位取號平板送出）',
  })
  async createTicket(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: CreateWaitlistTicketDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @I18nLang() lang: string,
    @Session() session: UserSession | null,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WaitlistTicketResponseDto> {
    const qrSessionValue: unknown = req.cookies?.[WAITLIST_QR_SESSION_COOKIE];
    const tablet = await this.tabletsService.findByCredential(
      req.cookies?.[TABLET_DEVICE_COOKIE],
    );
    const ticket = await this.waitlistService.createTicket(
      organizationSlug,
      dto,
      tablet ? null : session?.user.id || null,
      toLanguage(lang),
      idempotencyKey,
      false,
      qrSessionValue,
      tablet,
    );

    const renewed = await this.waitlistService.renewQrSession(
      organizationSlug,
      qrSessionValue,
    );
    if (renewed) setWaitlistQrSessionCookie(res, renewed);

    return ticket;
  }

  @Post('tickets/admin')
  @Roles({ waitlist: ['update'] }, 'organizationSlug')
  @Audit('waitlistTicket', { response: true })
  @ApiHeader({
    description: '同一次登記重試請帶同一把鍵，重送會回傳既有號碼牌',
    name: 'Idempotency-Key',
    required: false,
  })
  @ApiOperation({
    summary: '店員代客登記候位',
    description: '不受暫停取號與營業時間限制',
  })
  createTicketByStaff(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: StaffWaitlistTicketDto,
    @IdempotencyKey() idempotencyKey: string | null,
    @I18nLang() lang: string,
  ): Promise<WaitlistTicketResponseDto> {
    return this.waitlistService.createTicket(
      organizationSlug,
      dto,
      null,
      dto.lang ?? toLanguage(lang),
      idempotencyKey,
      true,
    );
  }

  @Get('tickets')
  @Roles({ waitlist: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '後台候位清單（進行中＋今日已結束）' })
  listAdmin(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<AdminWaitlistResponseDto> {
    return this.waitlistService.listAdmin(organizationSlug);
  }

  @Get('tickets/list')
  @Roles({ waitlist: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '後台號碼牌歷史列表' })
  @ApiOkResponse({ type: WaitlistTicketListResponseDto })
  listTickets(
    @Param('organizationSlug') organizationSlug: string,
    @Query() query: WaitlistTicketPaginationQueryDto,
  ): Promise<WaitlistTicketListResponseDto> {
    return this.waitlistService.listTickets(organizationSlug, query);
  }

  @Get('tickets/no-show')
  @RequireTablet('waitlist')
  @ApiOperation({ summary: '還能報到的過號號碼牌（門市的候位取號平板）' })
  listNoShowTickets(
    @Param('organizationSlug') organizationSlug: string,
    @CurrentTablet() tablet: AuthenticatedTablet,
  ): Promise<NoShowWaitlistTicketDto[]> {
    return this.waitlistService.listNoShowTickets(organizationSlug, tablet);
  }

  @Get('tickets/called')
  @RequireTablet('order')
  @ApiOperation({ summary: '已叫號、還沒入座的號碼牌（門市的點餐平板）' })
  listCalledTickets(
    @Param('organizationSlug') organizationSlug: string,
    @CurrentTablet() tablet: AuthenticatedTablet,
  ): Promise<CalledWaitlistTicketDto[]> {
    return this.waitlistService.listCalledTickets(organizationSlug, tablet);
  }

  @Get('stats')
  @Roles({ waitlist: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '候位統計' })
  stats(
    @Param('organizationSlug') organizationSlug: string,
    @Query() { since, until }: WaitlistStatsQueryDto,
  ): Promise<WaitlistStatsResponseDto> {
    return this.waitlistService.getStats(
      organizationSlug,
      new Date(since),
      until ? new Date(until) : undefined,
    );
  }

  @Get('tickets/:ticketId')
  @ApiOperation({ summary: '查詢號碼牌（公開）' })
  getTicket(
    @Param('organizationSlug') organizationSlug: string,
    @Param('ticketId') ticketId: string,
  ): Promise<WaitlistTicketDetailResponseDto> {
    return this.waitlistService.getTicket(organizationSlug, ticketId);
  }

  @Post('tickets/:ticketId/cancel')
  @ApiOperation({ summary: '顧客取消候位' })
  cancelTicket(
    @Param('organizationSlug') organizationSlug: string,
    @Param('ticketId') ticketId: string,
  ): Promise<WaitlistTicketResponseDto> {
    return this.waitlistService.cancelTicket(organizationSlug, ticketId);
  }

  @Post('tickets/:ticketId/confirm')
  @ApiOperation({
    summary: '顧客保留候位或回覆確認前往（候位中或已叫號）',
  })
  confirmTicket(
    @Param('organizationSlug') organizationSlug: string,
    @Param('ticketId') ticketId: string,
  ): Promise<WaitlistTicketResponseDto> {
    return this.waitlistService.confirmTicket(organizationSlug, ticketId);
  }

  @Post('tickets/rejoin')
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiOperation({
    summary: '過號的顧客回到店內報到，重新排隊',
    description:
      '須在過號後重新掃描門市現場候位 QR code，或由該門市的候位取號平板送出；帶來的號碼牌中最後結束的一張是 30 分鐘內過號、還沒報到過、且沒有其他進行中的號碼牌時，排到同組等候中的第 2 組之後，否則 ticket 為 null',
  })
  async rejoin(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: RejoinWaitlistDto,
    @Session() session: UserSession | null,
    @Req() req: Request,
  ): Promise<RejoinWaitlistResponseDto> {
    const tablet = await this.tabletsService.findByCredential(
      req.cookies?.[TABLET_DEVICE_COOKIE],
    );

    return this.waitlistService.rejoinQueue(
      organizationSlug,
      dto.ticketIds,
      tablet ? null : session?.user.id || null,
      req.cookies?.[WAITLIST_QR_SESSION_COOKIE],
      tablet,
    );
  }

  @Post('tickets/seat')
  @Throttle({
    [ANONYMOUS_THROTTLER]: { limit: 30, ttl: minutes(1) },
    [HOURLY_THROTTLER]: { limit: 150, ttl: hours(1) },
  })
  @ApiOperation({
    summary: '顧客掃內用桌號 QR code，或在點餐平板點選號碼後入座',
    description:
      '須持有該門市的內用桌號點餐 QR session，或由該門市的點餐平板送出；把已叫號的號碼牌標成入座；沒有已叫號的，而最後結束的一張是 30 分鐘內過號、且沒有其他進行中的號碼牌，就把那張標成入座（報到過一次又過號的不算）',
  })
  async seatAtTable(
    @Param('organizationSlug') organizationSlug: string,
    @Body() dto: SeatWaitlistTicketsDto,
    @Session() session: UserSession | null,
    @Req() req: Request,
  ): Promise<SeatWaitlistTicketsResponseDto> {
    const tablet = await this.tabletsService.findByCredential(
      req.cookies?.[TABLET_DEVICE_COOKIE],
    );

    return this.waitlistService.seatAtTable(
      organizationSlug,
      req.cookies?.[ORDER_QR_SESSION_COOKIE] as string | undefined,
      dto.ticketIds,
      tablet ? null : session?.user.id || null,
      tablet,
    );
  }

  @Patch('tickets/:ticketId')
  @Roles({ waitlist: ['update'] }, 'organizationSlug')
  @Audit('waitlistTicket', { param: 'ticketId' })
  @ApiOperation({
    summary: '修改號碼牌',
    description: '僅限進行中；人數換到其他分組時改發新組號碼並排到最後',
  })
  updateTicket(
    @Param('organizationSlug') organizationSlug: string,
    @Param('ticketId') ticketId: string,
    @Body() dto: StaffWaitlistTicketDto,
  ): Promise<WaitlistTicketResponseDto> {
    return this.waitlistService.updateTicket(organizationSlug, ticketId, dto);
  }

  @Patch('tickets/:ticketId/transitions/:status')
  @Roles({ waitlist: ['update'] }, 'organizationSlug')
  @Audit('waitlistTicket', { param: 'ticketId' })
  @ApiOperation({
    summary: '叫號／入座／過號／取消',
    description: '已叫號可再次叫號；過號可補入座',
  })
  transitionTicket(
    @Param('organizationSlug') organizationSlug: string,
    @Param('ticketId') ticketId: string,
    @Param('status', new ParseEnumPipe(STAFF_TRANSITION_STATUSES))
    status: StaffTransitionStatus,
  ): Promise<WaitlistTicketResponseDto> {
    return this.waitlistService.transitionTicket(
      organizationSlug,
      ticketId,
      status,
    );
  }

  @Get('settings')
  @Roles({ waitlistSetting: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '候位設定' })
  settings(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<WaitlistSettingsResponseDto> {
    return this.waitlistService.getSettingsBySlug(organizationSlug);
  }
}
