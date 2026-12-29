import { Module } from '@nestjs/common';

import { EcpayModule } from '../ecpay/ecpay.module.js';
import { LeaderboardsModule } from '../leaderboards/leaderboards.module.js';
import { MailsModule } from '../mails/mails.module.js';
import { PayrollModule } from '../payroll/payroll.module.js';

import { AdminCustomerReportsController } from './admin-customer-reports.controller.js';
import { AdminPromotionReportsController } from './admin-promotion-reports.controller.js';
import { BreakEvenReportService } from './break-even-report.service.js';
import { CustomerReportService } from './customer-report.service.js';
import { InventoryReportService } from './inventory-report.service.js';
import { InvoiceNotificationsService } from './invoice-notifications.service.js';
import { InvoicePeriodReportService } from './invoice-period-report.service.js';
import { InvoiceReconciliationService } from './invoice-reconciliation.service.js';
import { MenuEngineeringReportService } from './menu-engineering-report.service.js';
import { PersonnelCostReportService } from './personnel-cost-report.service.js';
import { PromotionReportService } from './promotion-report.service.js';
import { ReportCsvService } from './report-csv.service.js';
import { ReportsController } from './reports.controller.js';
import { SalesReportService } from './sales-report.service.js';
import { StaffMealNotificationsService } from './staff-meal-notifications.service.js';
import { StaffMealReportService } from './staff-meal-report.service.js';
import { StaffMealRosterPdfService } from './staff-meal-roster-pdf.service.js';

@Module({
  imports: [EcpayModule, LeaderboardsModule, MailsModule, PayrollModule],
  controllers: [
    AdminCustomerReportsController,
    AdminPromotionReportsController,
    ReportsController,
  ],
  providers: [
    BreakEvenReportService,
    CustomerReportService,
    InventoryReportService,
    InvoiceNotificationsService,
    InvoicePeriodReportService,
    InvoiceReconciliationService,
    MenuEngineeringReportService,
    PersonnelCostReportService,
    PromotionReportService,
    ReportCsvService,
    SalesReportService,
    StaffMealNotificationsService,
    StaffMealReportService,
    StaffMealRosterPdfService,
  ],
  exports: [
    InvoiceNotificationsService,
    InvoiceReconciliationService,
    StaffMealNotificationsService,
  ],
})
export class ReportsModule {}
