import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { and, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { AttendanceNotificationsService } from '../attendance/attendance-notifications.service.js';
import { anniversary } from '../attendance/leave-rules.js';
import { ChecklistRemindersService } from '../checklists/checklist-reminders.service.js';
import {
  CRON_ENABLED,
  INVOICE_RECONCILIATION_CRON_ENABLED,
} from '../common/constants/cron.js';
import { PLATFORM_TIMEZONE } from '../common/constants/timezone.js';
import { CouponsService } from '../coupons/coupons.service.js';
import { CustomerRewardsService } from '../customer-rewards/customer-rewards.service.js';
import { AUDIT_LOG_RETENTION_MONTHS } from '../db/schema/audit.js';
import { HANDOVER_NOTE_RETENTION_MONTHS } from '../db/schema/bulletin.js';
import * as schema from '../db/schema/index.js';
import { DeletedRecordsService } from '../deleted-records/deleted-records.service.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { EmailCampaignSenderService } from '../email-campaigns/email-campaign-sender.service.js';
import { EquipmentNotificationsService } from '../equipment/equipment-notifications.service.js';
import { GAME_RUN_TTL_MS } from '../game-runs/game-rules.js';
import { ImageOrphansService } from '../images/image-orphans.service.js';
import { InventoryNotificationsService } from '../inventory/inventory-notifications.service.js';
import { InventoryTransactionsService } from '../inventory/inventory-transactions.service.js';
import { MenuStockService } from '../inventory/menu-stock.service.js';
import { PurchaseOrdersService } from '../inventory/purchase-orders.service.js';
import { SupplierBillNotificationsService } from '../inventory/supplier-bill-notifications.service.js';
import { LeaderboardSettlementService } from '../leaderboards/leaderboard-settlement.service.js';
import { MemberTierNotificationsService } from '../member-tiers/member-tier-notifications.service.js';
import { MemberTiersService } from '../member-tiers/member-tiers.service.js';
import { OrderNotificationsService } from '../orders/order-notifications.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { PartnerSettlementsService } from '../partners/partner-settlements.service.js';
import { PartnerUsageAlertsService } from '../partners/partner-usage-alerts.service.js';
import {
  PayrollRulesService,
  type PayrollDataIssue,
} from '../payroll/payroll-rules.service.js';
import { PointsService } from '../points/points.service.js';
import { PushService } from '../push/push.service.js';
import { StaffNotificationsService } from '../push/staff-notifications.service.js';
import { InvoiceNotificationsService } from '../reports/invoice-notifications.service.js';
import { InvoiceReconciliationService } from '../reports/invoice-reconciliation.service.js';
import { StaffMealNotificationsService } from '../reports/staff-meal-notifications.service.js';
import { AdminReservationsService } from '../reservations/admin-reservations.service.js';
import { ReservationNotificationsService } from '../reservations/reservation-notifications.service.js';
import { ReservationSlipsService } from '../reservations/reservation-slips.service.js';
import { ReservationsService } from '../reservations/reservations.service.js';
import { SharedCartsService } from '../shared-carts/shared-carts.service.js';
import { NameModerationService } from '../users/name-moderation.service.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

const ECPAY_CALLBACK_LOG_RETENTION_MONTHS = 6;
const ATTENDANCE_AUDIT_RETENTION_MONTHS = 60;
// 食品良好衛生規範準則 §11 至少保存五年；健康檢查是特種個資，期滿即刪除（個資法 §11）
// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=I0050021&flno=11
const HEALTH_CHECK_RETENTION_MONTHS = 60;
const MEMBER_BARCODE_REDEMPTION_RETENTION_MONTHS = 12;
const NEW_CUSTOMER_IDENTITY_RETENTION_MONTHS = 12;

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly attendanceNotificationsService: AttendanceNotificationsService,
    private readonly couponsService: CouponsService,
    private readonly deletedRecordsService: DeletedRecordsService,
    private readonly equipmentNotificationsService: EquipmentNotificationsService,
    private readonly imageOrphansService: ImageOrphansService,
    private readonly inventoryNotificationsService: InventoryNotificationsService,
    private readonly inventoryTransactionsService: InventoryTransactionsService,
    private readonly memberTiersService: MemberTiersService,
    private readonly menuStockService: MenuStockService,
    private readonly orderNotificationsService: OrderNotificationsService,
    private readonly ordersService: OrdersService,
    private readonly payrollRulesService: PayrollRulesService,
    private readonly pointsService: PointsService,
    private readonly purchaseOrdersService: PurchaseOrdersService,
    private readonly pushService: PushService,
    private readonly sharedCartsService: SharedCartsService,
    private readonly waitlistService: WaitlistService,
    private readonly invoiceNotificationsService: InvoiceNotificationsService,
    private readonly nameModerationService: NameModerationService,
    private readonly staffNotificationsService: StaffNotificationsService,
    private readonly memberTierNotificationsService: MemberTierNotificationsService,
    private readonly checklistRemindersService: ChecklistRemindersService,
    private readonly invoiceReconciliationService: InvoiceReconciliationService,
    private readonly adminReservationsService: AdminReservationsService,
    private readonly reservationsService: ReservationsService,
    private readonly reservationNotificationsService: ReservationNotificationsService,
    private readonly reservationSlipsService: ReservationSlipsService,
    private readonly leaderboardSettlementService: LeaderboardSettlementService,
    private readonly customerRewardsService: CustomerRewardsService,
    private readonly staffMealNotificationsService: StaffMealNotificationsService,
    private readonly partnerSettlementsService: PartnerSettlementsService,
    private readonly partnerUsageAlertsService: PartnerUsageAlertsService,
    private readonly supplierBillNotificationsService: SupplierBillNotificationsService,
    private readonly emailCampaignSenderService: EmailCampaignSenderService,
  ) {}

  private lastOverdueCheck = new Date();

  @Cron(CronExpression.EVERY_MINUTE)
  async handleWaitlistOverdueCron() {
    const checkedAt = new Date();

    try {
      await this.waitlistService.emitNewlyOverdue(this.lastOverdueCheck);
      this.lastOverdueCheck = checkedAt;
    } catch (error) {
      this.logger.error('處理逾時候位號碼牌失敗', error);
    }
  }

  private lastReservationOverdueCheck = new Date();

  @Cron(CronExpression.EVERY_MINUTE)
  async handleReservationOverdueCron() {
    const checkedAt = new Date();

    try {
      await this.adminReservationsService.emitNewlyOverdue(
        this.lastReservationOverdueCheck,
      );
      this.lastReservationOverdueCheck = checkedAt;
    } catch (error) {
      this.logger.error('處理逾時訂位失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !CRON_ENABLED })
  async handleStaffAlertsCron() {
    try {
      const notified =
        await this.staffNotificationsService.notifyUnattendedOrders();

      if (notified) this.logger.log(`推播 ${notified} 張沒人看的新訂單`);
    } catch (error) {
      this.logger.error('推播沒人看的新訂單失敗', error);
    }
    try {
      const notified =
        await this.staffNotificationsService.notifyOfflinePrinters();

      if (notified) this.logger.log(`推播 ${notified} 台離線的發票機`);
    } catch (error) {
      this.logger.error('推播離線的發票機失敗', error);
    }
    try {
      const notified =
        await this.staffNotificationsService.notifyReservedTablesInUse();

      if (notified) this.logger.log(`推播 ${notified} 筆訂位桌還有其他客人`);
    } catch (error) {
      this.logger.error('推播訂位桌還有其他客人失敗', error);
    }
    try {
      const notified =
        await this.staffNotificationsService.notifyUnansweredServiceCalls();

      if (notified)
        this.logger.log(`再次推播 ${notified} 筆沒人處理的桌邊呼叫`);
    } catch (error) {
      this.logger.error('再次推播沒人處理的桌邊呼叫失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, { disabled: !CRON_ENABLED })
  async handleReservationSlipsCron() {
    try {
      const enqueued = await this.reservationSlipsService.enqueueDue();

      if (enqueued) this.logger.log(`排印 ${enqueued} 張預約小單`);
    } catch (error) {
      this.logger.error('排印預約小單失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, {
    disabled: !CRON_ENABLED,
    waitForCompletion: true,
  })
  async handleReservationRemindersCron() {
    try {
      const reminded = await this.reservationNotificationsService.remindDue();

      if (reminded) this.logger.log(`寄出 ${reminded} 封訂位提醒`);
    } catch (error) {
      this.logger.error('寄送訂位提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE, {
    disabled: !CRON_ENABLED,
    waitForCompletion: true,
  })
  async handleEmailCampaignsCron() {
    try {
      const sent = await this.emailCampaignSenderService.sendDue();

      if (sent) this.logger.log(`寄出 ${sent} 封會員通知信`);
    } catch (error) {
      this.logger.error('寄送會員通知信失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_HOUR, { disabled: !CRON_ENABLED })
  async handleWaitlistExpiryCron() {
    try {
      const expired = await this.waitlistService.expireStaleTickets();

      if (expired) this.logger.log(`作廢 ${expired} 張逾時候位號碼牌`);
    } catch (error) {
      this.logger.error('作廢逾時候位號碼牌失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleBirthdayCouponsCron() {
    try {
      const members = await this.couponsService.issueBirthdayCoupons();

      if (members) this.logger.log(`為 ${members} 位當月壽星發放生日券`);
    } catch (error) {
      this.logger.error('發放生日券失敗', error);
    }
  }

  // 只在月初結算，之後才出餐或退款的訂單留到下一期；1 日失敗或停機時 2、3 日補上
  @Cron('20 0 1-3 * *', {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePartnerSettlementCron() {
    try {
      const settled =
        await this.partnerSettlementsService.settlePreviousMonth();

      if (settled) this.logger.log(`結算 ${settled} 位合作對象上個月的分潤`);
    } catch (error) {
      this.logger.error('結算合作對象分潤失敗', error);
    }
  }

  // 每天檢查上個月結算了沒，1 日當天失敗或停機時隔天補上
  @Cron('10 0 * * *', {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleLeaderboardSettlementCron() {
    try {
      const settled =
        await this.leaderboardSettlementService.settlePreviousMonth();

      if (settled) this.logger.log(`結算 ${settled} 個上個月的排行榜`);
    } catch (error) {
      this.logger.error('結算排行榜失敗', error);
    }
    try {
      const issued = await this.customerRewardsService.issuePending();

      if (issued) this.logger.log(`發放 ${issued} 份排行榜或里程碑獎勵`);
    } catch (error) {
      this.logger.error('發放獎勵失敗', error);
    }
  }

  // 補上里程碑當下沒處理完的，並在白天寄出得獎通知
  @Cron('5 10-20 * * *', {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleCustomerRewardsCron() {
    try {
      await this.customerRewardsService.processPending();
    } catch (error) {
      this.logger.error('處理獎勵失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleMemberTierExpiryCron() {
    try {
      const { downgraded, failed } = await this.memberTiersService.expireDue();

      if (downgraded) this.logger.log(`${downgraded} 位會員的等級到期降級`);
      if (failed) this.logger.error(`${failed} 位會員的到期等級評定失敗`);
    } catch (error) {
      this.logger.error('評定到期的會員等級失敗', error);
    }

    await this.handleMemberTierChangesCron();
  }

  @Cron(CronExpression.EVERY_HOUR, {
    disabled: !CRON_ENABLED,
    waitForCompletion: true,
  })
  async handleMemberTierChangesCron() {
    try {
      const notified =
        await this.memberTierNotificationsService.notifyPending();

      if (notified) this.logger.log(`寄出 ${notified} 封會員等級變更通知`);
    } catch (error) {
      this.logger.error('寄送會員等級變更通知失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_10AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleMemberTierRetentionReminderCron() {
    try {
      const notified =
        await this.memberTierNotificationsService.remindRetention();

      if (notified) this.logger.log(`寄出 ${notified} 封會員保級提醒`);
    } catch (error) {
      this.logger.error('寄送會員保級提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleExpiredLotsCron() {
    try {
      const organizations =
        await this.inventoryTransactionsService.wasteExpiredLots();
      for (const organizationId of organizations)
        await this.menuStockService.refresh(organizationId);

      if (organizations.length)
        this.logger.log(`${organizations.length} 間門市的到期批次已記為報廢`);
    } catch (error) {
      this.logger.error('到期批次記為報廢失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_HOUR, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleOfferDailyLimitResetCron() {
    try {
      const organizations = await this.menuStockService.resetDailyLimits();

      if (organizations)
        this.logger.log(`恢復 ${organizations} 間門市的每日限量`);
    } catch (error) {
      this.logger.error('恢復每日限量失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePayrollRuleIngestCron() {
    try {
      const { written } = await this.payrollRulesService.ingest();

      if (written.length)
        this.logger.log(`更新 ${written.join(', ')} 薪資規則集`);
    } catch (error) {
      this.logger.error('匯入官方投保分級表失敗', error);
    }
    try {
      const { written } = await this.payrollRulesService.ingestHolidays();

      if (written.length)
        this.logger.log(`更新 ${written.join(', ')} 年國定假日`);
    } catch (error) {
      this.logger.error('匯入政府行政機關辦公日曆表失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleLowStockDigestCron() {
    try {
      const notified =
        await this.inventoryNotificationsService.notifyLowStockDigest();

      if (notified) this.logger.log(`寄出 ${notified} 封低庫存摘要`);
    } catch (error) {
      this.logger.error('寄送低庫存摘要失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePurchaseOrderDraftsCron() {
    try {
      const drafted = await this.purchaseOrdersService.generateDrafts();

      if (drafted) this.logger.log(`產生或補入 ${drafted} 張採購單草稿`);
    } catch (error) {
      this.logger.error('產生採購單草稿失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePriceChangeDigestCron() {
    try {
      const notified =
        await this.inventoryNotificationsService.notifyPriceChangeDigest();

      if (notified) this.logger.log(`寄出 ${notified} 封食材報價變動摘要`);
    } catch (error) {
      this.logger.error('寄送食材報價變動摘要失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleSupplierBillDigestCron() {
    try {
      const notified =
        await this.supplierBillNotificationsService.notifyDueDigest();

      if (notified) this.logger.log(`寄出 ${notified} 封應付貨款提醒`);
    } catch (error) {
      this.logger.error('寄送應付貨款提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleMaintenanceDigestCron() {
    try {
      const notified =
        await this.equipmentNotificationsService.notifyMaintenanceDigest();

      if (notified) this.logger.log(`寄出 ${notified} 封設備保養提醒`);
    } catch (error) {
      this.logger.error('寄送設備保養提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleFoodHygieneDigestCron() {
    try {
      const notified =
        await this.attendanceNotificationsService.notifyFoodHygieneDigest();

      if (notified)
        this.logger.log(`寄出 ${notified} 封健康檢查與衛生訓練提醒`);
    } catch (error) {
      this.logger.error('寄送健康檢查與衛生訓練提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleDailySalesDigestCron() {
    try {
      const notified =
        await this.orderNotificationsService.notifyDailySalesDigest();

      if (notified) this.logger.log(`寄出 ${notified} 封營業摘要`);
    } catch (error) {
      this.logger.error('寄送營業摘要失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_8AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePlatformDailyDigestCron() {
    let sweptImages = 0;
    try {
      const { kinds } = await this.imageOrphansService.sweep(true);
      sweptImages = kinds.reduce((sum, { count }) => sum + count, 0);
    } catch (error) {
      this.logger.error('清除孤兒圖片失敗', error);
    }

    let payrollDataIssues: PayrollDataIssue[] = [];
    try {
      payrollDataIssues = await this.payrollRulesService.dataIssues();
    } catch (error) {
      this.logger.error('檢查薪資官方資料失敗', error);
    }

    try {
      const notified =
        await this.orderNotificationsService.notifyPlatformDailyDigest(
          new Date(),
          sweptImages,
          payrollDataIssues,
        );

      if (notified) this.logger.log(`寄出 ${notified} 封全平台每日總覽`);
    } catch (error) {
      this.logger.error('寄送全平台每日總覽失敗', error);
    }
  }

  @Cron('35 5 * * *', {
    disabled: !INVOICE_RECONCILIATION_CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleInvoiceReconciliationCron() {
    try {
      const differences = await this.invoiceReconciliationService.reconcile();

      if (differences)
        this.logger.warn(
          `和綠界核對發票發現差異（各門市合計 ${differences} 筆）`,
        );
    } catch (error) {
      this.logger.error('和綠界核對發票失敗', error);
    }
  }

  @Cron('0 9 1-15 1,3,5,7,9,11 *', {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleInvoiceFilingReminderCron() {
    try {
      const notified =
        await this.invoiceNotificationsService.notifyFilingReminder();

      if (notified) this.logger.log(`寄出 ${notified} 封發票申報提醒`);
    } catch (error) {
      this.logger.error('寄送發票申報提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_9AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePartnerUsageAlertCron() {
    try {
      const notified = await this.partnerUsageAlertsService.notifyUsageSpikes();

      if (notified) this.logger.log(`寄出 ${notified} 封合作碼用量異常通知`);
    } catch (error) {
      this.logger.error('寄送合作碼用量異常通知失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_9AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleStaffMealLimitReminderCron() {
    try {
      const notified =
        await this.staffMealNotificationsService.notifyLimitExceeded();

      if (notified) this.logger.log(`寄出 ${notified} 封員工伙食超額提醒`);
    } catch (error) {
      this.logger.error('寄送員工伙食超額提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_9AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleAnnualLeaveEntitlementCron() {
    try {
      const notified =
        await this.attendanceNotificationsService.notifyAnnualLeaveEntitlements();

      if (notified) this.logger.log(`寄出 ${notified} 封特休取得通知`);
    } catch (error) {
      this.logger.error('寄送特休取得通知失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_10AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePointsExpiryReminderCron() {
    try {
      const notified = await this.pointsService.notifyExpiringPoints();

      if (notified) this.logger.log(`寄出 ${notified} 封點數到期提醒`);
    } catch (error) {
      this.logger.error('寄送點數到期提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async handleMissingClockOutCron() {
    try {
      const notified =
        await this.attendanceNotificationsService.notifyMissingClockOuts();

      if (notified) this.logger.log(`寄出 ${notified} 封補打下班卡提醒`);
    } catch (error) {
      this.logger.error('寄送補打下班卡提醒失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async handleChecklistRemindersCron() {
    try {
      const { recorded, reminded } =
        await this.checklistRemindersService.checkStores();

      if (recorded) this.logger.log(`留下 ${recorded} 份未填的檢查表紀錄`);
      if (reminded) this.logger.log(`送出 ${reminded} 則檢查表未填完提醒`);
    } catch (error) {
      this.logger.error('檢查未填完的檢查表失敗', error);
    }
  }

  // https://docs.nestjs.com/techniques/task-scheduling#declarative-cron-jobs
  @Cron(CronExpression.EVERY_HOUR, {
    disabled: !CRON_ENABLED,
    waitForCompletion: true,
  })
  async handleNameModerationCron() {
    if (this.nameModerationService.enabled) {
      try {
        const moderated = await this.nameModerationService.moderatePending();

        if (moderated) this.logger.log(`審核 ${moderated} 個名稱與暱稱`);
      } catch (error) {
        this.logger.error('審核名稱與暱稱失敗', error);
      }
    }

    try {
      const notified = await this.nameModerationService.notifyRejectedNames();

      if (notified) this.logger.log(`寄出 ${notified} 封名稱未通過審核通知`);
    } catch (error) {
      this.logger.error('寄送名稱未通過審核通知失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleCleanupCron() {
    const cleanupTargets = [
      { label: 'Sessions', table: schema.session },
      { label: 'Verifications', table: schema.verification },
      { label: 'Tablet pairings', table: schema.tabletPairing },
      { label: 'Tablet member grants', table: schema.tabletMemberGrant },
      { label: 'Tablet member approvals', table: schema.tabletMemberApproval },
    ];

    const now = new Date();

    await Promise.all(
      cleanupTargets.map(async ({ label, table }) => {
        try {
          const { rowCount } = await this.db
            .delete(table)
            .where(lt(table.expiresAt, now));

          if (!rowCount) return;

          this.logger.log(`清除 ${rowCount} 筆過期 ${label}`);
        } catch (error) {
          this.logger.error(`清除過期 ${label} 失敗`, error);
        }
      }),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleWaitlistPersonalDataCron() {
    try {
      const erased = await this.waitlistService.erasePersonalData();

      if (erased) this.logger.log(`清除 ${erased} 張已結束候位號碼牌的個資`);
    } catch (error) {
      this.logger.error('清除候位個資失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleReservationPersonalDataCron() {
    try {
      const erased = await this.reservationsService.erasePersonalData();

      if (erased) this.logger.log(`清除 ${erased} 筆已結束訂位的個資`);
    } catch (error) {
      this.logger.error('清除訂位個資失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleOrderPersonalDataCron() {
    try {
      const erased = await this.ordersService.erasePersonalData();

      if (erased) this.logger.log(`清除 ${erased} 筆已結束訪客訂單的聯絡資料`);
    } catch (error) {
      this.logger.error('清除訪客訂單個資失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handlePushSubscriptionRetentionCron() {
    try {
      const purged = await this.pushService.purgeEnded();

      if (purged)
        this.logger.log(`刪除 ${purged} 筆訂單或候位已結束的推播訂閱`);
    } catch (error) {
      this.logger.error('刪除已結束訂單與候位的推播訂閱失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async handleSharedCartAwaitingPaymentCron() {
    try {
      await this.sharedCartsService.keepAwaitingPayment();
    } catch (error) {
      this.logger.error('延長付款中的共享點餐單失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleSharedCartRetentionCron() {
    try {
      const { carts, requests } = await this.sharedCartsService.purgeExpired();

      if (carts || requests)
        this.logger.log(
          `清除 ${carts} 張已失效的共享點餐單與 ${requests} 筆逾時的加入請求`,
        );
    } catch (error) {
      this.logger.error('清除失效共享點餐單失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleDeletedRecordRetentionCron() {
    try {
      const purged = await this.deletedRecordsService.purgeExpired();

      if (purged) this.logger.log(`清除 ${purged} 筆超過保留期限的刪除留存`);
    } catch (error) {
      this.logger.error('清除過期刪除留存失敗', error);
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleAuditLogRetentionCron() {
    await this.purge(
      '異動紀錄',
      schema.auditLog,
      anniversary(new Date(), -AUDIT_LOG_RETENTION_MONTHS),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleEcpayCallbackLogRetentionCron() {
    await this.purge(
      '綠界回調紀錄',
      schema.ecpayCallbackLog,
      anniversary(new Date(), -ECPAY_CALLBACK_LOG_RETENTION_MONTHS),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleAttendanceAuditRetentionCron() {
    await this.purge(
      '出勤稽核紀錄',
      schema.attendanceAudit,
      anniversary(new Date(), -ATTENDANCE_AUDIT_RETENTION_MONTHS),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleHealthCheckRetentionCron() {
    await this.purge(
      '健康檢查紀錄',
      schema.attendanceHealthCheck,
      anniversary(new Date(), -HEALTH_CHECK_RETENTION_MONTHS),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleMemberBarcodeRedemptionRetentionCron() {
    await this.purge(
      '會員條碼核銷紀錄',
      schema.memberBarcodeRedemption,
      anniversary(new Date(), -MEMBER_BARCODE_REDEMPTION_RETENTION_MONTHS),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleGameRunRetentionCron() {
    await this.purge(
      '沒送出成績的小遊戲紀錄',
      schema.gameRun,
      new Date(Date.now() - GAME_RUN_TTL_MS),
      isNull(schema.gameRun.submittedAt),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleNewCustomerIdentityRetentionCron() {
    await this.purge(
      '新客資格紀錄',
      schema.newCustomerIdentity,
      anniversary(new Date(), -NEW_CUSTOMER_IDENTITY_RETENTION_MONTHS),
    );
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM, {
    disabled: !CRON_ENABLED,
    timeZone: PLATFORM_TIMEZONE,
  })
  async handleHandoverNoteRetentionCron() {
    const cutoff = anniversary(new Date(), -HANDOVER_NOTE_RETENTION_MONTHS);

    await this.purge(
      '已處理的交接事項',
      schema.handoverNote,
      cutoff,
      lt(schema.handoverNote.resolvedAt, cutoff),
    );
  }

  private async purge(
    label: string,
    table:
      | typeof schema.auditLog
      | typeof schema.ecpayCallbackLog
      | typeof schema.attendanceAudit
      | typeof schema.attendanceHealthCheck
      | typeof schema.gameRun
      | typeof schema.handoverNote
      | typeof schema.memberBarcodeRedemption
      | typeof schema.newCustomerIdentity,
    cutoff: Date,
    condition?: SQL,
  ): Promise<void> {
    try {
      const { rowCount } = await this.db.transaction(async (tx) => {
        // 到期清理不是使用者刪除，不留存到 deleted_record
        await tx.execute(
          sql`SELECT set_config('app.skip_deleted_record', 'on', true)`,
        );

        return tx
          .delete(table)
          .where(and(lt(table.createdAt, cutoff), condition));
      });

      if (!rowCount) return;

      this.logger.log(`清除 ${rowCount} 筆超過保留期限的${label}`);
    } catch (err) {
      this.logger.error(`清除過期${label}失敗`, err);
    }
  }
}
