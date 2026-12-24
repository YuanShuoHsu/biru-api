import { Inject, Injectable } from '@nestjs/common';

import { eq } from 'drizzle-orm';

import { attendanceEmployee } from '../db/schema/attendance.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import { lockEmployee, writeAudit } from './attendance-audit.js';
import { requireActiveEmployee } from './employee-lookup.js';
import { staffBenefitsToday } from './staff-benefits-today.js';

@Injectable()
export class StaffBenefitsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  async today(actor: AttendanceActor) {
    const employee = await requireActiveEmployee(actor, this.db);

    return {
      ...(await staffBenefitsToday(this.db, employee)),
      mealSignatureAgreedAt: employee.mealSignatureAgreedAt,
    };
  }

  async setMealSignature(actor: AttendanceActor, agreed: boolean) {
    await this.db.transaction(async (tx) => {
      const employee = await requireActiveEmployee(actor, tx);
      await lockEmployee(tx, actor.organizationId, employee.id);
      const { mealSignatureAgreedAt } = await requireActiveEmployee(actor, tx);
      if (agreed === !!mealSignatureAgreedAt) return;

      const after = { mealSignatureAgreedAt: agreed ? new Date() : null };
      await tx
        .update(attendanceEmployee)
        .set(after)
        .where(eq(attendanceEmployee.id, employee.id));
      await writeAudit(tx, actor, 'employee.update', employee.id, {
        before: { mealSignatureAgreedAt },
        after,
      });
    });

    return this.today(actor);
  }
}
