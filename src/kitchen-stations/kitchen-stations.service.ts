import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { and, asc, eq, sql } from 'drizzle-orm';

import { isUniqueViolation, pgConstraint } from '../common/utils/pg-errors.js';
import { kitchenStation } from '../db/schema/kitchen-stations.js';
import { printer } from '../db/schema/printers.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { KitchenStationResponseDto } from './dto/kitchen-station.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './kitchen-station-errors.js';

const columns = {
  id: kitchenStation.id,
  name: kitchenStation.name,
  sortOrder: kitchenStation.sortOrder,
  createdAt: kitchenStation.createdAt,
  updatedAt: kitchenStation.updatedAt,
};

const rethrowNameTaken = (error: unknown): never => {
  if (
    isUniqueViolation(error) &&
    pgConstraint(error) === 'kitchenStation_organizationId_name_idx'
  )
    throw conflictError('kitchenStationNameTaken');
  throw error;
};

@Injectable()
export class KitchenStationsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  findAll(organizationId: string): Promise<KitchenStationResponseDto[]> {
    return this.db
      .select(columns)
      .from(kitchenStation)
      .where(eq(kitchenStation.organizationId, organizationId))
      .orderBy(asc(kitchenStation.sortOrder), asc(kitchenStation.name));
  }

  async create(
    organizationId: string,
    name: string,
  ): Promise<KitchenStationResponseDto> {
    const created = await this.db
      .transaction(async (tx) => {
        const [{ sortOrder }] = await tx
          .select({
            sortOrder: sql<number>`coalesce(max(${kitchenStation.sortOrder}) + 1, 0)::integer`,
          })
          .from(kitchenStation)
          .where(eq(kitchenStation.organizationId, organizationId));
        const [row] = await tx
          .insert(kitchenStation)
          .values({ id: randomUUID(), name, organizationId, sortOrder })
          .returning(columns);

        return row;
      })
      .catch(rethrowNameTaken);

    return created;
  }

  async rename(
    organizationId: string,
    id: string,
    name: string,
  ): Promise<KitchenStationResponseDto> {
    const [updated] = await this.db
      .update(kitchenStation)
      .set({ name, updatedAt: new Date() })
      .where(
        and(
          eq(kitchenStation.id, id),
          eq(kitchenStation.organizationId, organizationId),
        ),
      )
      .returning(columns)
      .catch(rethrowNameTaken);
    if (!updated) throw notFoundError('kitchenStationNotFound');

    return updated;
  }

  async remove(organizationId: string, id: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [found] = await tx
        .select({ id: kitchenStation.id })
        .from(kitchenStation)
        .where(
          and(
            eq(kitchenStation.id, id),
            eq(kitchenStation.organizationId, organizationId),
          ),
        )
        .for('update');
      if (!found) throw notFoundError('kitchenStationNotFound');

      const [linked] = await tx
        .select({ id: printer.id })
        .from(printer)
        .where(eq(printer.kitchenStationId, id))
        .limit(1);
      if (linked) throw badRequestError('kitchenStationHasPrinter');

      await tx.delete(kitchenStation).where(eq(kitchenStation.id, id));
    });
  }
}
