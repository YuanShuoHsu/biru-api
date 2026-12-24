import { Inject, Injectable } from '@nestjs/common';

import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { requireActiveEmployee } from './employee-lookup.js';
import { staffBenefitsToday } from './staff-benefits-today.js';

@Injectable()
export class StaffBenefitsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  async today(actor: AttendanceActor) {
    return staffBenefitsToday(
      this.db,
      await requireActiveEmployee(actor, this.db),
    );
  }
}
