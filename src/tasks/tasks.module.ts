import { Module } from '@nestjs/common';

import { AttendanceModule } from '../attendance/attendance.module.js';
import { ChecklistsModule } from '../checklists/checklists.module.js';
import { CouponsModule } from '../coupons/coupons.module.js';
import { CustomerRewardsModule } from '../customer-rewards/customer-rewards.module.js';
import { DeletedRecordsModule } from '../deleted-records/deleted-records.module.js';
import { EmailCampaignsModule } from '../email-campaigns/email-campaigns.module.js';
import { EquipmentModule } from '../equipment/equipment.module.js';
import { ImagesModule } from '../images/images.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { LeaderboardsModule } from '../leaderboards/leaderboards.module.js';
import { MemberTiersModule } from '../member-tiers/member-tiers.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PartnersModule } from '../partners/partners.module.js';
import { PayrollModule } from '../payroll/payroll.module.js';
import { PointsModule } from '../points/points.module.js';
import { PushModule } from '../push/push.module.js';
import { StaffNotificationsModule } from '../push/staff-notifications.module.js';
import { ReportsModule } from '../reports/reports.module.js';
import { ReservationsModule } from '../reservations/reservations.module.js';
import { SharedCartsModule } from '../shared-carts/shared-carts.module.js';
import { UsersModule } from '../users/users.module.js';
import { WaitlistModule } from '../waitlist/waitlist.module.js';

import { TasksService } from './tasks.service.js';

@Module({
  imports: [
    AttendanceModule,
    ChecklistsModule,
    CouponsModule,
    CustomerRewardsModule,
    DeletedRecordsModule,
    EmailCampaignsModule,
    EquipmentModule,
    ImagesModule,
    InventoryModule,
    LeaderboardsModule,
    MemberTiersModule,
    OrdersModule,
    PartnersModule,
    PayrollModule,
    PointsModule,
    PushModule,
    StaffNotificationsModule,
    ReportsModule,
    ReservationsModule,
    SharedCartsModule,
    UsersModule,
    WaitlistModule,
  ],
  providers: [TasksService],
})
export class TasksModule {}
