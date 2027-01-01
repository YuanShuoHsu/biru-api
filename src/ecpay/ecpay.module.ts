import { EcpayOrderInvoiceController } from './ecpay-order-invoice.controller.js';
import { EcpayOrderCancellationController } from './ecpay-order-cancellation.controller.js';
import { EcpayOrderPaymentNotificationController } from './ecpay-order-payment-notification.controller.js';
import { EcpayOrderRefundController } from './ecpay-order-refund.controller.js';
import { EcpayAttentionController } from './ecpay-attention.controller.js';
import { EcpayMerchantsController } from './ecpay-merchants.controller.js';
import { EcpayController } from './ecpay.controller.js';
import { EcpayUnmatchedPaymentController } from './ecpay-unmatched-payment.controller.js';
import { InvoicePrinterController } from './invoice-printer.controller.js';
import { TaxRegistrationController } from './tax-registration.controller.js';

import { EcpayAddInvoiceWordSettingService } from './services/ecpay-add-invoice-word-setting.service.js';
import { EcpayAllowanceInvoiceService } from './services/ecpay-allowance-invoice.service.js';
import { EcpayAttentionService } from './services/ecpay-attention.service.js';
import { EcpayBaseService } from './services/ecpay-base.service.js';
import { EcpayCallbackLogService } from './services/ecpay-callback-log.service.js';
import { EcpayCheckBarcodeService } from './services/ecpay-check-barcode.service.js';
import { EcpayDoActionService } from './services/ecpay-do-action.service.js';
import { EcpayEmbeddedService } from './services/ecpay-embedded.service.js';
import { EcpayMerchantsService } from './services/ecpay-merchants.service.js';
import { EcpayGetAllowanceListService } from './services/ecpay-get-allowance-list.service.js';
import { EcpayGetGovInvoiceWordSettingService } from './services/ecpay-get-gov-invoice-word-setting.service.js';
import { EcpayGetInvoiceWordSettingService } from './services/ecpay-get-invoice-word-setting.service.js';
import { EcpayGetIssueInvoiceService } from './services/ecpay-get-issue-invoice.service.js';
import { EcpayGetIssueListService } from './services/ecpay-get-issue-list.service.js';
import { EcpayInvalidAllowanceService } from './services/ecpay-invalid-allowance.service.js';
import { EcpayInvalidInvoiceService } from './services/ecpay-invalid-invoice.service.js';
import { EcpayInvoiceAlertsService } from './services/ecpay-invoice-alerts.service.js';
import { EcpayInvoiceMerchantService } from './services/ecpay-invoice-merchant.service.js';
import { EcpayInvoicePrintService } from './services/ecpay-invoice-print.service.js';
import { EcpayIssueInvoiceService } from './services/ecpay-issue-invoice.service.js';
import { EcpayOrderCancellationService } from './services/ecpay-order-cancellation.service.js';
import { EcpayOrderInvoiceService } from './services/ecpay-order-invoice.service.js';
import { EcpayOrderRefundService } from './services/ecpay-order-refund.service.js';
import { EcpayUnmatchedPaymentRefundService } from './services/ecpay-unmatched-payment-refund.service.js';
import { EcpayPaymentMerchantService } from './services/ecpay-payment-merchant.service.js';
import { EcpayPaymentRefundNotificationsService } from './services/ecpay-payment-refund-notifications.service.js';
import { EcpayPreviousPaymentService } from './services/ecpay-previous-payment.service.js';
import { EcpayUnmatchedPaymentService } from './services/ecpay-unmatched-payment.service.js';
import { EcpayQueryCreditDetailService } from './services/ecpay-query-credit-detail.service.js';
import { EcpayQueryTradeInfoService } from './services/ecpay-query-trade-info.service.js';
import { EcpayStaffMealInvoiceService } from './services/ecpay-staff-meal-invoice.service.js';
import { EcpaySyncInvoiceWordSettingsService } from './services/ecpay-sync-invoice-word-settings.service.js';
import { EcpayTicketService } from './services/ecpay-ticket.service.js';
import { EcpayUnpaidOrderReconcileService } from './services/ecpay-unpaid-order-reconcile.service.js';
import { EcpayUpdateInvoiceWordStatusService } from './services/ecpay-update-invoice-word-status.service.js';
import { InvoicePrinterService } from './services/invoice-printer.service.js';

import { CouponsModule } from '../coupons/coupons.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { SelfRefundAlertService } from './services/self-refund-alert.service.js';
import { MailsModule } from '../mails/mails.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PointsModule } from '../points/points.module.js';
import { PrintersModule } from '../printers/printers.module.js';
import { NotificationsModule } from '../push/notifications.module.js';

import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';

const ECPAY_HTTP_TIMEOUT_MS = 15_000;

@Module({
  imports: [
    CouponsModule,
    InventoryModule,
    HttpModule.register({ timeout: ECPAY_HTTP_TIMEOUT_MS }),
    MailsModule,
    NotificationsModule,
    OrdersModule,
    PointsModule,
    PrintersModule,
  ],
  controllers: [
    EcpayAttentionController,
    EcpayController,
    EcpayMerchantsController,
    EcpayOrderCancellationController,
    EcpayOrderInvoiceController,
    EcpayOrderPaymentNotificationController,
    EcpayOrderRefundController,
    EcpayUnmatchedPaymentController,
    InvoicePrinterController,
    TaxRegistrationController,
  ],
  providers: [
    EcpayAllowanceInvoiceService,
    EcpayAttentionService,
    EcpayBaseService,
    EcpayCallbackLogService,
    EcpayCheckBarcodeService,
    EcpayDoActionService,
    EcpayEmbeddedService,
    EcpayInvalidAllowanceService,
    EcpayInvalidInvoiceService,
    EcpayMerchantsService,
    EcpayOrderRefundService,
    EcpayPaymentMerchantService,
    EcpayPaymentRefundNotificationsService,
    EcpayPreviousPaymentService,
    EcpayUnmatchedPaymentRefundService,
    EcpayUnmatchedPaymentService,
    EcpayQueryCreditDetailService,
    EcpayQueryTradeInfoService,
    EcpayTicketService,
    EcpayUnpaidOrderReconcileService,
    EcpayGetAllowanceListService,
    EcpayGetGovInvoiceWordSettingService,
    EcpayGetIssueInvoiceService,
    EcpayGetIssueListService,
    EcpayGetInvoiceWordSettingService,
    EcpayAddInvoiceWordSettingService,
    EcpayUpdateInvoiceWordStatusService,
    EcpayInvoiceAlertsService,
    EcpayInvoiceMerchantService,
    EcpayInvoicePrintService,
    EcpayIssueInvoiceService,
    EcpayOrderCancellationService,
    EcpayOrderInvoiceService,
    EcpayStaffMealInvoiceService,
    EcpaySyncInvoiceWordSettingsService,
    InvoicePrinterService,
    SelfRefundAlertService,
  ],
  exports: [
    EcpayGetIssueListService,
    EcpayInvoiceMerchantService,
    EcpayOrderRefundService,
    EcpayTicketService,
    SelfRefundAlertService,
  ],
})
export class EcpayModule {}
