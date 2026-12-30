import { Controller, Delete, Get, HttpCode, Put } from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';

import { Audit } from '../common/decorators/audit.decorator.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { PrinterCredentialsDto } from '../printers/dto/printer.dto.js';
import { PRINTER_AUDIT } from '../printers/printer-audit.js';

import {
  LabelPrinterSettingDto,
  LabelPrinterStatusDto,
} from './dto/label-printer.dto.js';
import { LabelPrinterService } from './label-printer.service.js';

@ApiTags('organizations')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/label-printer')
export class LabelPrinterController {
  constructor(private readonly labelPrinterService: LabelPrinterService) {}

  @Get()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @ApiOkResponse({ type: LabelPrinterSettingDto })
  @ApiOperation({ summary: '查看標籤機設定' })
  async find(
    @OrganizationId() organizationId: string,
  ): Promise<LabelPrinterSettingDto> {
    return {
      printer: await this.labelPrinterService.getPrinter(organizationId),
    };
  }

  @Get('status')
  @Roles({ order: ['read'] }, 'organizationSlug')
  @ApiOkResponse({ type: LabelPrinterStatusDto })
  @ApiOperation({ summary: '標籤機是否在線與缺紙等狀況（訂單頁顯示提示用）' })
  status(
    @OrganizationId() organizationId: string,
  ): Promise<LabelPrinterStatusDto> {
    return this.labelPrinterService.getStatus(organizationId);
  }

  @Put()
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiOkResponse({ type: PrinterCredentialsDto })
  @ApiOperation({ summary: '設定標籤機，或重設帳密（舊帳密立即失效）' })
  register(
    @OrganizationId() organizationId: string,
  ): Promise<PrinterCredentialsDto> {
    return this.labelPrinterService.register(organizationId);
  }

  @Delete()
  @HttpCode(204)
  @Roles({ organization: ['update'] }, 'organizationSlug')
  @Audit(PRINTER_AUDIT)
  @ApiNoContentResponse()
  @ApiOperation({ summary: '移除標籤機，並取消排隊中的杯貼' })
  remove(@OrganizationId() organizationId: string): Promise<void> {
    return this.labelPrinterService.remove(organizationId);
  }
}
