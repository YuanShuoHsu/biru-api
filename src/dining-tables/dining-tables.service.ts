import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  arrayOverlaps,
  asc,
  eq,
  gt,
  inArray,
  type SQL,
} from 'drizzle-orm';

import { lockOrganization } from '../common/utils/organizations.js';
import { isUniqueViolation } from '../common/utils/pg-errors.js';
import {
  diningTable,
  diningTableCombination,
} from '../db/schema/dining-tables.js';
import { organization } from '../db/schema/organizations.js';
import {
  RESERVATION_ACTIVE_STATUSES,
  reservation,
  reservationTable,
} from '../db/schema/reservations.js';
import { storeLayout } from '../db/schema/store-layout.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  CreateDiningTableCombinationDto,
  CreateDiningTablesDto,
  DiningTableReservationDto,
  DiningTablesResponseDto,
  UpdateDiningTablesDto,
} from './dto/dining-table.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './dining-table-errors.js';
import { findTableNumbers } from './table-numbers.js';

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

const columns = {
  createdAt: true,
  id: true,
  maxPartySize: true,
  minPartySize: true,
  tableNumber: true,
  updatedAt: true,
} as const;

const assertPartySize = ({
  maxPartySize,
  minPartySize,
}: Pick<CreateDiningTablesDto, 'maxPartySize' | 'minPartySize'>): void => {
  if (minPartySize > maxPartySize)
    throw badRequestError('diningTablePartySizeInvalid');
};

@Injectable()
export class DiningTablesService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  private findTables(
    db: Pick<DrizzleDB, 'query'>,
    organizationId: string,
    where?: SQL,
  ) {
    return db.query.diningTable.findMany({
      where: and(eq(diningTable.organizationId, organizationId), where),
      columns,
      orderBy: asc(diningTable.tableNumber),
    });
  }

  async findAll(organizationId: string): Promise<DiningTablesResponseDto> {
    const [tables, combinations] = await Promise.all([
      this.findTables(this.db, organizationId),
      this.db.query.diningTableCombination.findMany({
        where: eq(diningTableCombination.organizationId, organizationId),
        columns: { id: true, tableNumbers: true },
        orderBy: asc(diningTableCombination.tableNumbers),
      }),
    ]);
    const seats = new Map(
      tables.map(({ maxPartySize, tableNumber }) => [
        tableNumber,
        maxPartySize,
      ]),
    );

    return {
      combinations: combinations.map(({ id, tableNumbers }) => ({
        id,
        maxPartySize: tableNumbers.reduce(
          (sum, tableNumber) => sum + (seats.get(tableNumber) ?? 0),
          0,
        ),
        tableNumbers,
      })),
      tables,
    };
  }

  async create(
    organizationId: string,
    { tableNumbers, ...partySize }: CreateDiningTablesDto,
  ): Promise<void> {
    assertPartySize(partySize);

    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, organizationId);

      const taken = await this.findTables(
        tx,
        organizationId,
        inArray(diningTable.tableNumber, tableNumbers),
      );
      if (taken.length)
        throw conflictError('diningTableNumberTaken', {
          tableNumbers: taken.map(({ tableNumber }) => tableNumber).join(', '),
        });

      await tx.insert(diningTable).values(
        tableNumbers.map((tableNumber) => ({
          ...partySize,
          id: randomUUID(),
          organizationId,
          tableNumber,
        })),
      );
      await this.syncTableCount(tx, organizationId);
    });
  }

  // 還在用 dineInTableCount 的畫面以為桌號是 1 到此數，所以存最大的桌號
  private async syncTableCount(tx: Tx, organizationId: string): Promise<void> {
    const tableNumbers = await findTableNumbers(tx, organizationId);

    await tx
      .update(organization)
      .set({ dineInTableCount: tableNumbers.at(-1) ?? null })
      .where(eq(organization.id, organizationId));
  }

  async update(
    organizationId: string,
    { ids, ...partySize }: UpdateDiningTablesDto,
  ): Promise<void> {
    assertPartySize(partySize);

    await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(diningTable)
        .set(partySize)
        .where(
          and(
            eq(diningTable.organizationId, organizationId),
            inArray(diningTable.id, ids),
          ),
        )
        .returning({ id: diningTable.id });
      if (updated.length !== ids.length)
        throw notFoundError('diningTableNotFound');
    });
  }

  async remove(organizationId: string, ids: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      // 訂位排桌也先鎖門市列，刪桌期間不會有人剛好訂到這張桌
      await lockOrganization(tx, organizationId);

      const tables = await this.findTables(
        tx,
        organizationId,
        inArray(diningTable.id, ids),
      );
      if (tables.length !== ids.length)
        throw notFoundError('diningTableNotFound');
      const tableNumbers = tables.map(({ tableNumber }) => tableNumber);

      const reservations = await this.findUpcoming(
        tx,
        organizationId,
        tableNumbers,
      );
      if (reservations.length)
        throw conflictError(
          'diningTableHasReservations',
          { count: reservations.length },
          { reservations },
        );

      await tx
        .delete(diningTableCombination)
        .where(
          and(
            eq(diningTableCombination.organizationId, organizationId),
            arrayOverlaps(diningTableCombination.tableNumbers, tableNumbers),
          ),
        );
      await tx.delete(diningTable).where(inArray(diningTable.id, ids));
      await this.clearLayoutTables(tx, organizationId, tableNumbers);
      await this.syncTableCount(tx, organizationId);
    });
  }

  private async findUpcoming(
    tx: Tx,
    organizationId: string,
    tableNumbers: number[],
  ): Promise<DiningTableReservationDto[]> {
    const occupied = tx
      .select({ id: reservationTable.reservationId })
      .from(reservationTable)
      .where(
        and(
          eq(reservationTable.organizationId, organizationId),
          inArray(reservationTable.tableNumber, tableNumbers),
          inArray(reservationTable.status, [...RESERVATION_ACTIVE_STATUSES]),
          gt(reservationTable.endAt, new Date()),
        ),
      );
    const upcoming = await tx.query.reservation.findMany({
      where: inArray(reservation.id, occupied),
      columns: { id: true, name: true, partySize: true, startAt: true },
      with: { tables: { columns: { tableNumber: true } } },
      orderBy: asc(reservation.startAt),
    });

    return upcoming.map(({ tables, ...found }) => ({
      ...found,
      tableNumbers: tables
        .map(({ tableNumber }) => tableNumber)
        .toSorted((a, b) => a - b),
    }));
  }

  private async clearLayoutTables(
    tx: Tx,
    organizationId: string,
    tableNumbers: number[],
  ): Promise<void> {
    const where = eq(storeLayout.organizationId, organizationId);
    const [layout] = await tx
      .select({ data: storeLayout.data })
      .from(storeLayout)
      .where(where)
      .for('update');
    if (!layout) return;

    const removed = new Set<number | undefined>(tableNumbers);
    if (!layout.data.items.some(({ tableNumber }) => removed.has(tableNumber)))
      return;

    await tx
      .update(storeLayout)
      .set({
        data: {
          ...layout.data,
          items: layout.data.items.map(({ tableNumber, ...item }) =>
            tableNumber === undefined || removed.has(tableNumber)
              ? item
              : { ...item, tableNumber },
          ),
        },
      })
      .where(where);
  }

  async createCombination(
    organizationId: string,
    { tableNumbers }: CreateDiningTableCombinationDto,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockOrganization(tx, organizationId);

      const tables = await this.findTables(
        tx,
        organizationId,
        inArray(diningTable.tableNumber, tableNumbers),
      );
      const existing = new Set(tables.map(({ tableNumber }) => tableNumber));
      const unknown = tableNumbers.filter((number) => !existing.has(number));
      if (unknown.length)
        throw badRequestError('diningTableNumberUnknown', {
          tableNumbers: unknown.join(', '),
        });

      await tx
        .insert(diningTableCombination)
        .values({
          id: randomUUID(),
          organizationId,
          tableNumbers: tableNumbers.toSorted((a, b) => a - b),
        })
        .catch((error: unknown) => {
          if (isUniqueViolation(error))
            throw conflictError('diningTableCombinationTaken');
          throw error;
        });
    });
  }

  async removeCombinations(
    organizationId: string,
    ids: string[],
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const deleted = await tx
        .delete(diningTableCombination)
        .where(
          and(
            eq(diningTableCombination.organizationId, organizationId),
            inArray(diningTableCombination.id, ids),
          ),
        )
        .returning({ id: diningTableCombination.id });
      if (deleted.length !== ids.length)
        throw notFoundError('diningTableCombinationNotFound');
    });
  }
}
