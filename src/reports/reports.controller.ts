import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { I18nLang } from 'nestjs-i18n';

import { toLanguage } from '../common/utils/language.js';
import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { qrCardPdfFile } from '../orders/qr-card-pdf.decorator.js';

import { BreakEvenReportService } from './break-even-report.service.js';
import { CustomerReportService } from './customer-report.service.js';
import {
  BreakEvenReportPageQueryDto,
  BreakEvenReportQueryDto,
  BreakEvenReportResponseDto,
} from './dto/break-even-report.dto.js';
import {
  CustomerReportPageQueryDto,
  CustomerReportQueryDto,
  CustomerReportResponseDto,
} from './dto/customer-report.dto.js';
import {
  InventoryReportPageQueryDto,
  InventoryReportResponseDto,
} from './dto/inventory-report.dto.js';
import { InputInvoiceReportResponseDto } from './dto/input-invoice-report.dto.js';
import {
  InvoicePeriodReportQueryDto,
  InvoicePeriodReportResponseDto,
} from './dto/invoice-period-report.dto.js';
import {
  MenuEngineeringReportPageQueryDto,
  MenuEngineeringReportResponseDto,
} from './dto/menu-engineering-report.dto.js';
import { OffPeakHoursResponseDto } from './dto/off-peak-hours.dto.js';
import {
  PersonnelCostReportPageQueryDto,
  PersonnelCostReportQueryDto,
  PersonnelCostReportResponseDto,
} from './dto/personnel-cost-report.dto.js';
import {
  PromotionReportPageQueryDto,
  PromotionReportResponseDto,
} from './dto/promotion-report.dto.js';
import { ReportRangeQueryDto } from './dto/report-range-query.dto.js';
import {
  SalesReportPageQueryDto,
  SalesReportQueryDto,
  SalesReportResponseDto,
} from './dto/sales-report.dto.js';
import {
  StaffMealReportPageQueryDto,
  StaffMealReportQueryDto,
  StaffMealReportResponseDto,
  StaffMealRosterQueryDto,
} from './dto/staff-meal-report.dto.js';
import { StoreSalesReportResponseDto } from './dto/store-sales-report.dto.js';
import { InputInvoiceReportService } from './input-invoice-report.service.js';
import { InventoryReportService } from './inventory-report.service.js';
import { InvoicePeriodReportService } from './invoice-period-report.service.js';
import { MenuEngineeringReportService } from './menu-engineering-report.service.js';
import { OffPeakHoursService } from './off-peak-hours.service.js';
import { PersonnelCostReportService } from './personnel-cost-report.service.js';
import { PromotionReportService } from './promotion-report.service.js';
import { ReportCsvService } from './report-csv.service.js';
import { SalesReportService } from './sales-report.service.js';
import { StaffMealReportService } from './staff-meal-report.service.js';
import { StaffMealRosterPdfService } from './staff-meal-roster-pdf.service.js';
import { StoreSalesReportService } from './store-sales-report.service.js';

export const csvFile = (csv: string, filename: string) =>
  new StreamableFile(Buffer.from(csv), {
    type: 'text/csv; charset=utf-8',
    disposition: `attachment; filename="${filename}"`,
  });

@ApiTags('reports')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/reports')
export class ReportsController {
  constructor(
    private readonly breakEvenReportService: BreakEvenReportService,
    private readonly customerReportService: CustomerReportService,
    private readonly inputInvoiceReportService: InputInvoiceReportService,
    private readonly inventoryReportService: InventoryReportService,
    private readonly invoicePeriodReportService: InvoicePeriodReportService,
    private readonly menuEngineeringReportService: MenuEngineeringReportService,
    private readonly offPeakHoursService: OffPeakHoursService,
    private readonly personnelCostReportService: PersonnelCostReportService,
    private readonly promotionReportService: PromotionReportService,
    private readonly reportCsvService: ReportCsvService,
    private readonly salesReportService: SalesReportService,
    private readonly staffMealReportService: StaffMealReportService,
    private readonly staffMealRosterPdfService: StaffMealRosterPdfService,
    private readonly storeSalesReportService: StoreSalesReportService,
  ) {}

  @Get('sales')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢銷售報表' })
  @ApiOkResponse({ type: SalesReportResponseDto })
  findSales(
    @OrganizationId() organizationId: string,
    @Query() query: SalesReportPageQueryDto,
  ): Promise<SalesReportResponseDto> {
    return this.salesReportService.getSalesReport(organizationId, query);
  }

  @Get('sales/export.csv')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出銷售報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportSales(
    @OrganizationId() organizationId: string,
    @Query() query: SalesReportQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .sales(organizationId, query)
      .then((csv) => csvFile(csv, 'sales-report.csv'));
  }

  @Get('store-sales')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '並排比較呼叫者可以看營收、且和本店同幣別的各門市銷售',
  })
  @ApiOkResponse({ type: StoreSalesReportResponseDto })
  async findStoreSales(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Query() query: SalesReportQueryDto,
  ): Promise<StoreSalesReportResponseDto> {
    return this.storeSalesReportService.getStoreSalesReport(
      await this.revenueStores(session, organizationId),
      query,
    );
  }

  @Get('store-sales/export.csv')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出各門市銷售比較 CSV：每組每間門市一列' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportStoreSales(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Query() query: SalesReportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.reportCsvService.storeSales(
      await this.revenueStores(session, organizationId),
      query,
    );

    return csvFile(csv, 'store-sales-report.csv');
  }

  private revenueStores({ user }: UserSession, organizationId: string) {
    return this.storeSalesReportService.findRevenueStores(
      { id: user.id, isPlatformAdmin: user.role === 'admin' },
      organizationId,
    );
  }

  @Get('inventory')
  @Roles({ inventoryTransaction: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢庫存報表' })
  @ApiOkResponse({ type: InventoryReportResponseDto })
  findInventory(
    @OrganizationId() organizationId: string,
    @Query() query: InventoryReportPageQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<InventoryReportResponseDto> {
    return this.inventoryReportService.getInventoryReport(
      organizationId,
      query,
      canReadPurchasing,
    );
  }

  @Get('inventory/export.csv')
  @Roles({ inventoryTransaction: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出庫存報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportInventory(
    @OrganizationId() organizationId: string,
    @Query() query: ReportRangeQueryDto,
    @HasPermission({ purchasing: ['read'] }) canReadPurchasing: boolean,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .inventory(organizationId, query, canReadPurchasing)
      .then((csv) => csvFile(csv, 'inventory-report.csv'));
  }
  @Get('personnel')
  @Roles({ payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢人事成本報表' })
  @ApiOkResponse({ type: PersonnelCostReportResponseDto })
  findPersonnel(
    @OrganizationId() organizationId: string,
    @Query() query: PersonnelCostReportPageQueryDto,
  ): Promise<PersonnelCostReportResponseDto> {
    return this.personnelCostReportService.getPersonnelCostReport(
      organizationId,
      query,
    );
  }

  @Get('personnel/export.csv')
  @Roles({ payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出人事成本報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportPersonnel(
    @OrganizationId() organizationId: string,
    @Query() query: PersonnelCostReportQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .personnel(organizationId, query.month)
      .then((csv) => csvFile(csv, 'personnel-report.csv'));
  }

  @Get('staff-meals')
  @Roles({ payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '查詢員工伙食報表：每位員工當月的免費份數、食譜成本，以及超過每人每月上限不可列為費用的金額',
  })
  @ApiOkResponse({ type: StaffMealReportResponseDto })
  findStaffMeals(
    @OrganizationId() organizationId: string,
    @Query() query: StaffMealReportPageQueryDto,
  ): Promise<StaffMealReportResponseDto> {
    return this.staffMealReportService.getStaffMealReport(
      organizationId,
      query,
    );
  }

  @Get('staff-meals/export.csv')
  @Roles({ payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出員工伙食報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportStaffMeals(
    @OrganizationId() organizationId: string,
    @Query() query: StaffMealReportQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .staffMeals(organizationId, query.month)
      .then((csv) => csvFile(csv, `staff-meals-${query.month}.csv`));
  }

  @Get('staff-meals/pdf')
  @Roles({ payslip: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '下載員工就食名單 PDF（A4）：每位員工一列並留簽名欄，後面附每次點餐的電子簽章時間、品項與成本',
  })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async findStaffMealRosterPdf(
    @OrganizationId() organizationId: string,
    @Param('organizationSlug') organizationSlug: string,
    @Query() { month }: StaffMealRosterQueryDto,
    @I18nLang() lang: string,
  ): Promise<StreamableFile> {
    return qrCardPdfFile(
      await this.staffMealRosterPdfService.render(
        organizationId,
        month,
        toLanguage(lang),
      ),
      `staff-meals-${encodeURIComponent(organizationSlug)}-${month}`,
    );
  }

  @Get('break-even')
  @Roles({ operatingCost: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢損益平衡報表：固定成本、銷貨成本、營業稅與每日需求營業額',
  })
  @ApiOkResponse({ type: BreakEvenReportResponseDto })
  findBreakEven(
    @OrganizationId() organizationId: string,
    @Query() query: BreakEvenReportPageQueryDto,
  ): Promise<BreakEvenReportResponseDto> {
    return this.breakEvenReportService.getBreakEvenReport(
      organizationId,
      query,
    );
  }

  @Get('break-even/export.csv')
  @Roles({ operatingCost: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出損益平衡報表的品項毛利 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportBreakEven(
    @OrganizationId() organizationId: string,
    @Query() query: BreakEvenReportQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .breakEven(organizationId, query)
      .then((csv) => csvFile(csv, 'break-even-report.csv'));
  }

  @Get('invoices')
  @Roles({ operatingCost: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '查詢發票期別報表：依統一編號彙總雙月期的開立、作廢、折讓彙總，以及未開立與退款發票處理失敗的訂單',
  })
  @ApiOkResponse({ type: InvoicePeriodReportResponseDto })
  async findInvoices(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Query() query: InvoicePeriodReportQueryDto,
  ): Promise<InvoicePeriodReportResponseDto> {
    return this.invoicePeriodReportService.getInvoicePeriodReport(
      await this.taxpayerStores(organizationId, session),
      query.period,
    );
  }

  @Get('invoices/export.csv')
  @Roles({ operatingCost: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '匯出發票期別明細 CSV：期內開立的每張發票（含已作廢）與每張折讓；稅額只列打統一編號的單據',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportInvoices(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Query() query: InvoicePeriodReportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.reportCsvService.invoices(
      await this.taxpayerStores(organizationId, session),
      query.period,
    );

    return csvFile(csv, `invoices-${query.period}.csv`);
  }

  @Get('input-invoices')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary:
      '查詢進項發票清單：依統一編號彙總在這一期申報的供應商發票，以及還沒登記發票的進貨單',
  })
  @ApiOkResponse({ type: InputInvoiceReportResponseDto })
  async findInputInvoices(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Query() query: InvoicePeriodReportQueryDto,
  ): Promise<InputInvoiceReportResponseDto> {
    return this.inputInvoiceReportService.getInputInvoiceReport(
      await this.taxpayerStores(organizationId, session),
      query.period,
    );
  }

  @Get('input-invoices/export.csv')
  @Roles({ purchasing: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出進項發票清單 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  async exportInputInvoices(
    @OrganizationId() organizationId: string,
    @Session() session: UserSession,
    @Query() query: InvoicePeriodReportQueryDto,
  ): Promise<StreamableFile> {
    const csv = await this.reportCsvService.inputInvoices(
      await this.taxpayerStores(organizationId, session),
      query.period,
    );

    return csvFile(csv, `input-invoices-${query.period}.csv`);
  }

  private taxpayerStores(organizationId: string, { user }: UserSession) {
    return this.invoicePeriodReportService.findTaxpayerStores(organizationId, {
      id: user.id,
      isPlatformAdmin: user.role === 'admin',
    });
  }

  @Get('menu-engineering')
  @Roles({ operatingCost: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢品項獲利（菜單工程）報表：依每份毛利與銷量把品項分成四類',
  })
  @ApiOkResponse({ type: MenuEngineeringReportResponseDto })
  findMenuEngineering(
    @OrganizationId() organizationId: string,
    @Query() query: MenuEngineeringReportPageQueryDto,
  ): Promise<MenuEngineeringReportResponseDto> {
    return this.menuEngineeringReportService.getMenuEngineeringReport(
      organizationId,
      query,
    );
  }

  @Get('menu-engineering/export.csv')
  @Roles({ operatingCost: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出品項獲利（菜單工程）報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportMenuEngineering(
    @OrganizationId() organizationId: string,
    @Query() query: ReportRangeQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .menuEngineering(organizationId, query)
      .then((csv) => csvFile(csv, 'menu-engineering-report.csv'));
  }

  @Get('promotions')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢促銷成效報表：各自動促銷的使用次數與折扣總額' })
  @ApiOkResponse({ type: PromotionReportResponseDto })
  findPromotions(
    @OrganizationId() organizationId: string,
    @Query() query: PromotionReportPageQueryDto,
  ): Promise<PromotionReportResponseDto> {
    return this.promotionReportService.getPromotionReport(
      organizationId,
      query,
    );
  }

  @Get('promotions/export.csv')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出促銷成效報表 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportPromotions(
    @OrganizationId() organizationId: string,
    @Query() query: ReportRangeQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .promotions(organizationId, query)
      .then((csv) => csvFile(csv, 'promotion-report.csv'));
  }

  @Get('off-peak-hours')
  @Roles({ revenue: ['read'] }, 'organizationSlug')
  @ApiOperation({
    summary: '查詢離峰時段建議：最近 8 週星期×小時的平均單量與可設定促銷的時段',
  })
  @ApiOkResponse({ type: OffPeakHoursResponseDto })
  findOffPeakHours(
    @OrganizationId() organizationId: string,
  ): Promise<OffPeakHoursResponseDto> {
    return this.offPeakHoursService.getOffPeakHours(organizationId);
  }

  @Get('customers')
  @Roles({ customerReport: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '查詢門市顧客排行：淨消費金額與來店天數的名次' })
  @ApiOkResponse({ type: CustomerReportResponseDto })
  findCustomers(
    @OrganizationId() organizationId: string,
    @Query() query: CustomerReportPageQueryDto,
  ): Promise<CustomerReportResponseDto> {
    return this.customerReportService.getCustomerReport(organizationId, query);
  }

  @Get('customers/export.csv')
  @Roles({ customerReport: ['read'] }, 'organizationSlug')
  @ApiOperation({ summary: '匯出門市顧客排行 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  exportCustomers(
    @OrganizationId() organizationId: string,
    @Query() query: CustomerReportQueryDto,
  ): Promise<StreamableFile> {
    return this.reportCsvService
      .customers(organizationId, query)
      .then((csv) => csvFile(csv, 'customer-report.csv'));
  }
}
