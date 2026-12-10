import {
  CreateOrderTicketPrinterDto,
  OrderTicketJobDto,
  OrderTicketPrinterStatusDto,
  ReprintOrderTicketDto,
  UpdateOrderTicketPrinterDto,
} from './dto/order-ticket.dto.js';

import { OrderTicketService } from './order-ticket.service.js';

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import {
  PrinterCredentialsDto,
  PrinterDto,
  ResolvePrintJobDto,
} from '../printers/dto/printer.dto.js';
import { PRINTER_AUDIT } from '../printers/printer-audit.js';

@ApiTags('orders')
@Controller('organizations/:organizationSlug')
export class OrderTicketPrintersController {
  constructor(private readonly orderTicketService: OrderTicketService) {}

  @Get('order-ticket-printers')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOkResponse({ isArray: true, type: PrinterDto })
  @ApiOperation({ deprecated: true, summary: '查看工作單印表機設定' })
  findAll(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<PrinterDto[]> {
    return this.orderTicketService.listPrinters(organizationSlug);
  }

  @Get('order-ticket-printers/status')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ isArray: true, type: OrderTicketPrinterStatusDto })
  @ApiOperation({
    deprecated: true,
    summary: '工作單印表機是否在線（訂單頁顯示離線提示用）',
  })
  status(
    @Param('organizationSlug') organizationSlug: string,
  ): Promise<OrderTicketPrinterStatusDto[]> {
    return this.orderTicketService.listPrinterStatuses(organizationSlug);
  }

  @Post('order-ticket-printers')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiCreatedResponse({ type: PrinterCredentialsDto })
  @ApiOperation({
    deprecated: true,
    summary:
      '已停用：新增工作單印表機；只把目前製作中的訂單排進它的佇列，新訂單不再排工作單',
  })
  create(
    @Param('organizationSlug') organizationSlug: string,
    @Body() { name }: CreateOrderTicketPrinterDto,
  ): Promise<PrinterCredentialsDto> {
    return this.orderTicketService.createPrinter(organizationSlug, name);
  }

  @Patch('order-ticket-printers/:printerId')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiOkResponse({ type: PrinterDto })
  @ApiOperation({ deprecated: true, summary: '重新命名工作單印表機' })
  rename(
    @Param('organizationSlug') organizationSlug: string,
    @Param('printerId') printerId: string,
    @Body() { name }: UpdateOrderTicketPrinterDto,
  ): Promise<PrinterDto> {
    return this.orderTicketService.renamePrinter(
      organizationSlug,
      printerId,
      name,
    );
  }

  @Put('order-ticket-printers/:printerId/credentials')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiOkResponse({ type: PrinterCredentialsDto })
  @ApiOperation({
    deprecated: true,
    summary: '重設工作單印表機帳密（舊帳密立即失效）',
  })
  reset(
    @Param('organizationSlug') organizationSlug: string,
    @Param('printerId') printerId: string,
  ): Promise<PrinterCredentialsDto> {
    return this.orderTicketService.resetPrinter(organizationSlug, printerId);
  }

  @Put('order-ticket-printers/:printerId/default')
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiOkResponse({ type: PrinterDto })
  @ApiOperation({
    deprecated: true,
    summary: '設為預設工作單印表機：沒指定工作單印表機的品項改印到這台',
  })
  setDefault(
    @Param('organizationSlug') organizationSlug: string,
    @Param('printerId') printerId: string,
  ): Promise<PrinterDto> {
    return this.orderTicketService.setDefaultPrinter(
      organizationSlug,
      printerId,
    );
  }

  @Delete('order-ticket-printers/:printerId')
  @HttpCode(204)
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiNoContentResponse()
  @ApiOperation({
    deprecated: true,
    summary:
      '移除工作單印表機：還沒送出的工作單改排到品項現在對應的印表機，已送出的交給店員確認',
  })
  remove(
    @Param('organizationSlug') organizationSlug: string,
    @Param('printerId') printerId: string,
  ): Promise<void> {
    return this.orderTicketService.deletePrinter(organizationSlug, printerId);
  }

  @Post('orders/:orderId/order-tickets/reprint')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @ApiCreatedResponse({ isArray: true, type: OrderTicketJobDto })
  @ApiOperation({
    deprecated: true,
    summary: '重印工作單：在指定的工作單印表機各補印一張它負責的品項',
  })
  reprint(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Body() { printerIds }: ReprintOrderTicketDto,
  ): Promise<OrderTicketJobDto[]> {
    return this.orderTicketService.reprint(
      organizationSlug,
      orderId,
      printerIds,
    );
  }

  @Post('orders/:orderId/order-tickets/:jobId/resolution')
  @Roles({ order: ['update'] }, 'organizationSlug')
  @ApiCreatedResponse({ type: OrderTicketJobDto })
  @ApiOperation({
    deprecated: true,
    summary: '確認列印結果不明的工作單：有印出就結案，沒印出就重新排入佇列',
  })
  resolve(
    @Param('organizationSlug') organizationSlug: string,
    @Param('orderId') orderId: string,
    @Param('jobId') jobId: string,
    @Body() { printed }: ResolvePrintJobDto,
  ): Promise<OrderTicketJobDto> {
    return this.orderTicketService.resolveUnknown(
      organizationSlug,
      orderId,
      jobId,
      printed,
    );
  }
}
