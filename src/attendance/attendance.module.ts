import { Module } from '@nestjs/common';

import { MailsModule } from '../mails/mails.module.js';
import { NotificationsModule } from '../push/notifications.module.js';

import { AttendanceAnnualLeaveNoticeCsvService } from './attendance-annual-leave-notice-csv.service.js';
import { AttendanceAutoScheduleService } from './attendance-auto-schedule.service.js';
import { AttendanceAvailabilityController } from './attendance-availability.controller.js';
import { AttendanceAvailabilityService } from './attendance-availability.service.js';
import { AttendanceFoodHygieneController } from './attendance-food-hygiene.controller.js';
import { AttendanceFoodHygieneService } from './attendance-food-hygiene.service.js';
import { AttendanceHolidaySubstituteCsvService } from './attendance-holiday-substitute-csv.service.js';
import { AttendanceEmployeeCsvService } from './attendance-employee-csv.service.js';
import { AttendanceEmployeesController } from './attendance-employees.controller.js';
import { AttendanceEmployeesService } from './attendance-employees.service.js';
import { AttendanceLeavesController } from './attendance-leaves.controller.js';
import { AttendanceLeaveBalanceCsvService } from './attendance-leave-balance-csv.service.js';
import { AttendanceLeaveCaseCsvService } from './attendance-leave-case-csv.service.js';
import { AttendanceLeavesService } from './attendance-leaves.service.js';
import { AttendanceNotificationsService } from './attendance-notifications.service.js';
import { AttendanceParentalController } from './attendance-parental.controller.js';
import { AttendanceParentalReturnCsvService } from './attendance-parental-return-csv.service.js';
import { AttendanceParentalService } from './attendance-parental.service.js';
import { AttendanceRequestsController } from './attendance-requests.controller.js';
import { AttendanceRequestsService } from './attendance-requests.service.js';
import { AttendanceShiftChangesController } from './attendance-shift-changes.controller.js';
import { AttendanceShiftChangesService } from './attendance-shift-changes.service.js';
import { AttendanceShiftCsvService } from './attendance-shift-csv.service.js';
import { AttendanceShiftDraftsController } from './attendance-shift-drafts.controller.js';
import { AttendanceShiftDraftsService } from './attendance-shift-drafts.service.js';
import { AttendanceShiftTypesController } from './attendance-shift-types.controller.js';
import { AttendanceShiftTypesService } from './attendance-shift-types.service.js';
import { AttendanceShiftsController } from './attendance-shifts.controller.js';
import { AttendanceShiftsService } from './attendance-shifts.service.js';
import { AttendanceStaffingService } from './attendance-staffing.service.js';
import { StaffBenefitsService } from './staff-benefits.service.js';

@Module({
  imports: [MailsModule, NotificationsModule],
  controllers: [
    AttendanceEmployeesController,
    AttendanceFoodHygieneController,
    AttendanceShiftTypesController,
    AttendanceShiftsController,
    AttendanceShiftDraftsController,
    AttendanceShiftChangesController,
    AttendanceAvailabilityController,
    AttendanceRequestsController,
    AttendanceLeavesController,
    AttendanceParentalController,
  ],
  providers: [
    AttendanceEmployeesService,
    AttendanceEmployeeCsvService,
    AttendanceFoodHygieneService,
    AttendanceShiftTypesService,
    AttendanceShiftsService,
    AttendanceShiftDraftsService,
    AttendanceShiftChangesService,
    AttendanceAutoScheduleService,
    AttendanceShiftCsvService,
    AttendanceStaffingService,
    AttendanceAvailabilityService,
    AttendanceRequestsService,
    AttendanceLeavesService,
    AttendanceLeaveCaseCsvService,
    AttendanceLeaveBalanceCsvService,
    AttendanceAnnualLeaveNoticeCsvService,
    AttendanceHolidaySubstituteCsvService,
    AttendanceNotificationsService,
    AttendanceParentalService,
    AttendanceParentalReturnCsvService,
    StaffBenefitsService,
  ],
  exports: [
    AttendanceEmployeesService,
    AttendanceLeavesService,
    AttendanceNotificationsService,
    AttendanceParentalService,
    AttendanceShiftTypesService,
  ],
})
export class AttendanceModule {}
