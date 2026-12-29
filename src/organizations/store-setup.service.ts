import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import {
  lockOrganization,
  writeAudits,
} from '../attendance/attendance-audit.js';
import { attendanceShiftType } from '../db/schema/attendance.js';
import { kitchenStation } from '../db/schema/kitchen-stations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { CopyStoreSetupResponseDto } from './dto/copy-store-setup.dto.js';

@Injectable()
export class StoreSetupService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  copyFrom(
    actor: AttendanceActor,
    sourceOrganizationId: string,
  ): Promise<CopyStoreSetupResponseDto> {
    const { organizationId } = actor;

    return this.db.transaction(async (tx) => {
      await lockOrganization(tx, organizationId);

      const stations = await tx
        .select({
          name: kitchenStation.name,
          sortOrder: kitchenStation.sortOrder,
        })
        .from(kitchenStation)
        .where(eq(kitchenStation.organizationId, sourceOrganizationId));
      const copiedStations = stations.length
        ? await tx
            .insert(kitchenStation)
            .values(
              stations.map((station) => ({
                ...station,
                id: randomUUID(),
                organizationId,
              })),
            )
            .onConflictDoNothing()
            .returning({ id: kitchenStation.id })
        : [];

      const shiftTypes = await tx
        .select({
          name: attendanceShiftType.name,
          startTime: attendanceShiftType.startTime,
          endTime: attendanceShiftType.endTime,
        })
        .from(attendanceShiftType)
        .where(eq(attendanceShiftType.organizationId, sourceOrganizationId));
      const copiedShiftTypes = shiftTypes.length
        ? await tx
            .insert(attendanceShiftType)
            .values(
              shiftTypes.map((shiftType) => ({
                ...shiftType,
                id: randomUUID(),
                organizationId,
              })),
            )
            .onConflictDoNothing()
            .returning({
              id: attendanceShiftType.id,
              name: attendanceShiftType.name,
              startTime: attendanceShiftType.startTime,
              endTime: attendanceShiftType.endTime,
            })
        : [];
      await writeAudits(
        tx,
        actor,
        'shiftType.create',
        copiedShiftTypes.map(({ id, ...changes }) => ({
          resourceId: id,
          changes,
        })),
      );

      return {
        kitchenStations: copiedStations.length,
        shiftTypes: copiedShiftTypes.length,
      };
    });
  }
}
