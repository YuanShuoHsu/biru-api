import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, getTableColumns, isNull, ne } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { platformDateString } from '../common/constants/timezone.js';
import {
  attendanceEmployee,
  attendanceHealthCheck,
  attendanceHygieneTraining,
} from '../db/schema/attendance.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { AttendanceActor } from './attendance-actor.js';
import {
  auditChanges,
  lockEmployee,
  redactAuditFields,
  type Transaction,
  writeAudit,
} from './attendance-audit.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './attendance-errors.js';
import type {
  SaveAttendanceHealthCheckDto,
  SaveAttendanceHygieneTrainingDto,
} from './dto/attendance-food-hygiene.dto.js';
import { hygieneTrainingMissedYearsSql } from './food-hygiene-status.js';

const { organizationId: _healthCheckOrganization, ...HEALTH_CHECK_COLUMNS } =
  getTableColumns(attendanceHealthCheck);
const { organizationId: _trainingOrganization, ...HYGIENE_TRAINING_COLUMNS } =
  getTableColumns(attendanceHygieneTraining);

// 體檢資料是特種個資，紀錄本身五年後清除；稽核紀錄另外保存 60 個月，所以只記有無、不記日期
const HEALTH_CHECK_SENSITIVE_FIELDS = new Set(['checkedOn']);

const assertNotFuture = (date: string) => {
  if (date > platformDateString(new Date()))
    throw badRequestError('futureRecordDate');
};

// 食品良好衛生規範準則 §5 附件二、§11：紀錄至少保存五年，所以不提供刪除，登記錯誤以作廢處理
// https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=L0040122
@Injectable()
export class AttendanceFoodHygieneService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  async healthChecks(actor: AttendanceActor, employeeId: string) {
    await this.requireEmployee(this.db, actor, employeeId);
    return this.db
      .select(HEALTH_CHECK_COLUMNS)
      .from(attendanceHealthCheck)
      .where(eq(attendanceHealthCheck.employeeId, employeeId))
      .orderBy(
        desc(attendanceHealthCheck.checkedOn),
        desc(attendanceHealthCheck.createdAt),
      );
  }

  async createHealthCheck(
    actor: AttendanceActor,
    employeeId: string,
    { checkedOn }: SaveAttendanceHealthCheckDto,
  ) {
    assertNotFuture(checkedOn);
    return this.db.transaction(async (tx) => {
      await this.requireEmployee(tx, actor, employeeId);
      await lockEmployee(tx, actor.organizationId, employeeId);
      await this.assertNoHealthCheckOn(tx, employeeId, checkedOn);
      const [row] = await tx
        .insert(attendanceHealthCheck)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          employeeId,
          checkedOn,
        })
        .returning(HEALTH_CHECK_COLUMNS);
      await writeAudit(tx, actor, 'healthCheck.create', row.id, {
        employeeId,
        ...redactAuditFields({ checkedOn }, HEALTH_CHECK_SENSITIVE_FIELDS),
      });
      return row;
    });
  }

  async updateHealthCheck(
    actor: AttendanceActor,
    id: string,
    { checkedOn }: SaveAttendanceHealthCheckDto,
  ) {
    assertNotFuture(checkedOn);
    return this.db.transaction(async (tx) => {
      const before = await this.requireHealthCheck(tx, actor, id);
      await this.assertNoHealthCheckOn(tx, before.employeeId, checkedOn, id);
      const [row] = await tx
        .update(attendanceHealthCheck)
        .set({ checkedOn })
        .where(eq(attendanceHealthCheck.id, id))
        .returning(HEALTH_CHECK_COLUMNS);
      const changes = auditChanges(before, row);
      await writeAudit(tx, actor, 'healthCheck.update', id, {
        before: redactAuditFields(
          changes.before,
          HEALTH_CHECK_SENSITIVE_FIELDS,
        ),
        after: redactAuditFields(changes.after, HEALTH_CHECK_SENSITIVE_FIELDS),
      });
      return row;
    });
  }

  async voidHealthCheck(actor: AttendanceActor, id: string) {
    return this.db.transaction(async (tx) => {
      const before = await this.requireHealthCheck(tx, actor, id);
      const [row] = await tx
        .update(attendanceHealthCheck)
        .set({ voidedAt: new Date() })
        .where(eq(attendanceHealthCheck.id, id))
        .returning(HEALTH_CHECK_COLUMNS);
      await writeAudit(
        tx,
        actor,
        'healthCheck.void',
        id,
        auditChanges(before, row),
      );
      return row;
    });
  }

  async hygieneTrainings(actor: AttendanceActor, employeeId: string) {
    const [employee] = await this.db
      .select({ missedYears: hygieneTrainingMissedYearsSql })
      .from(attendanceEmployee)
      .innerJoin(user, eq(user.id, attendanceEmployee.userId))
      .where(
        and(
          eq(attendanceEmployee.id, employeeId),
          eq(attendanceEmployee.organizationId, actor.organizationId),
        ),
      );
    if (!employee) throw notFoundError();
    const data = await this.db
      .select(HYGIENE_TRAINING_COLUMNS)
      .from(attendanceHygieneTraining)
      .where(eq(attendanceHygieneTraining.employeeId, employeeId))
      .orderBy(
        desc(attendanceHygieneTraining.trainedOn),
        desc(attendanceHygieneTraining.createdAt),
      );
    return { data, missedYears: employee.missedYears };
  }

  async createHygieneTraining(
    actor: AttendanceActor,
    employeeId: string,
    dto: SaveAttendanceHygieneTrainingDto,
  ) {
    assertNotFuture(dto.trainedOn);
    return this.db.transaction(async (tx) => {
      await this.requireEmployee(tx, actor, employeeId);
      await lockEmployee(tx, actor.organizationId, employeeId);
      const [row] = await tx
        .insert(attendanceHygieneTraining)
        .values({
          id: randomUUID(),
          organizationId: actor.organizationId,
          employeeId,
          trainedOn: dto.trainedOn,
          minutes: dto.minutes,
          category: dto.category,
          course: dto.course,
          provider: dto.provider,
        })
        .returning(HYGIENE_TRAINING_COLUMNS);
      await writeAudit(tx, actor, 'hygieneTraining.create', row.id, {
        employeeId,
        ...dto,
      });
      return row;
    });
  }

  async updateHygieneTraining(
    actor: AttendanceActor,
    id: string,
    dto: SaveAttendanceHygieneTrainingDto,
  ) {
    assertNotFuture(dto.trainedOn);
    return this.db.transaction(async (tx) => {
      const before = await this.requireHygieneTraining(tx, actor, id);
      const [row] = await tx
        .update(attendanceHygieneTraining)
        .set({
          trainedOn: dto.trainedOn,
          minutes: dto.minutes,
          category: dto.category,
          course: dto.course,
          provider: dto.provider,
        })
        .where(eq(attendanceHygieneTraining.id, id))
        .returning(HYGIENE_TRAINING_COLUMNS);
      await writeAudit(
        tx,
        actor,
        'hygieneTraining.update',
        id,
        auditChanges(before, row),
      );
      return row;
    });
  }

  async voidHygieneTraining(actor: AttendanceActor, id: string) {
    return this.db.transaction(async (tx) => {
      const before = await this.requireHygieneTraining(tx, actor, id);
      const [row] = await tx
        .update(attendanceHygieneTraining)
        .set({ voidedAt: new Date() })
        .where(eq(attendanceHygieneTraining.id, id))
        .returning(HYGIENE_TRAINING_COLUMNS);
      await writeAudit(
        tx,
        actor,
        'hygieneTraining.void',
        id,
        auditChanges(before, row),
      );
      return row;
    });
  }

  private async requireEmployee(
    db: DrizzleDB | Transaction,
    actor: AttendanceActor,
    id: string,
  ) {
    const [employee] = await db
      .select({ id: attendanceEmployee.id })
      .from(attendanceEmployee)
      .where(
        and(
          eq(attendanceEmployee.id, id),
          eq(attendanceEmployee.organizationId, actor.organizationId),
        ),
      );
    if (!employee) throw notFoundError();
  }

  private async assertNoHealthCheckOn(
    tx: Transaction,
    employeeId: string,
    checkedOn: string,
    exceptId?: string,
  ) {
    const [existing] = await tx
      .select({ id: attendanceHealthCheck.id })
      .from(attendanceHealthCheck)
      .where(
        and(
          eq(attendanceHealthCheck.employeeId, employeeId),
          eq(attendanceHealthCheck.checkedOn, checkedOn),
          isNull(attendanceHealthCheck.voidedAt),
          exceptId ? ne(attendanceHealthCheck.id, exceptId) : undefined,
        ),
      );
    if (existing) throw conflictError('healthCheckExists');
  }

  private async requireHealthCheck(
    tx: Transaction,
    actor: AttendanceActor,
    id: string,
  ) {
    const where = and(
      eq(attendanceHealthCheck.id, id),
      eq(attendanceHealthCheck.organizationId, actor.organizationId),
      isNull(attendanceHealthCheck.voidedAt),
    );
    const [found] = await tx
      .select({ employeeId: attendanceHealthCheck.employeeId })
      .from(attendanceHealthCheck)
      .where(where);
    if (!found) throw notFoundError();
    await lockEmployee(tx, actor.organizationId, found.employeeId);
    const [row] = await tx
      .select(HEALTH_CHECK_COLUMNS)
      .from(attendanceHealthCheck)
      .where(where);
    if (!row) throw notFoundError();
    return row;
  }

  private async requireHygieneTraining(
    tx: Transaction,
    actor: AttendanceActor,
    id: string,
  ) {
    const [row] = await tx
      .select(HYGIENE_TRAINING_COLUMNS)
      .from(attendanceHygieneTraining)
      .where(
        and(
          eq(attendanceHygieneTraining.id, id),
          eq(attendanceHygieneTraining.organizationId, actor.organizationId),
          isNull(attendanceHygieneTraining.voidedAt),
        ),
      )
      .for('update');
    if (!row) throw notFoundError();
    return row;
  }
}
