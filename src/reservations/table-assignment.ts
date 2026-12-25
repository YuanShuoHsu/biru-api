import { ONLINE_RESERVABLE_SEAT_PERCENT } from './reservation-rules.js';

export interface DiningTableSize {
  tableNumber: number;
  minPartySize: number;
  maxPartySize: number;
}

export type TableAssignment =
  { tableNumbers: number[] } | { reason: 'noTable' | 'onlineSeatsFull' };

interface Candidate {
  tableNumbers: number[];
  minPartySize: number;
  maxPartySize: number;
}

const bySeatsThenNumbers = (a: Candidate, b: Candidate): number =>
  a.maxPartySize - b.maxPartySize ||
  b.minPartySize - a.minPartySize ||
  a.tableNumbers.length - b.tableNumbers.length ||
  a.tableNumbers[0] - b.tableNumbers[0];

const isWithinOnlineSeats = (seats: number, tables: DiningTableSize[]) =>
  seats * 100 <=
  tables.reduce((sum, { maxPartySize }) => sum + maxPartySize, 0) *
    ONLINE_RESERVABLE_SEAT_PERCENT;

const combine = (members: DiningTableSize[]): Candidate => ({
  maxPartySize: members.reduce((sum, t) => sum + t.maxPartySize, 0),
  minPartySize: Math.max(...members.map((t) => t.minPartySize)),
  tableNumbers: members
    .map(({ tableNumber }) => tableNumber)
    .sort((a, b) => a - b),
});

export interface TableOccupancy {
  tableNumber: number;
  startAt: Date;
  endAt: Date;
}

const overlaps = (
  a: Pick<TableOccupancy, 'endAt' | 'startAt'>,
  b: Pick<TableOccupancy, 'endAt' | 'startAt'>,
) => a.startAt < b.endAt && b.startAt < a.endAt;

/** 時段內同時被訂走的座位數最多有多少；前後兩組用同一張桌不重複計 */
export const occupancyDuring = (
  slot: Pick<TableOccupancy, 'endAt' | 'startAt'>,
  occupancies: TableOccupancy[],
  tables: DiningTableSize[],
): { occupiedTableNumbers: number[]; reservedSeats: number } => {
  const during = occupancies.filter((occupancy) => overlaps(occupancy, slot));
  const seats = new Map(
    tables.map(({ maxPartySize, tableNumber }) => [tableNumber, maxPartySize]),
  );
  const moments = [
    slot.startAt,
    ...during
      .map(({ startAt }) => startAt)
      .filter((startAt) => startAt > slot.startAt),
  ];

  return {
    occupiedTableNumbers: during.map(({ tableNumber }) => tableNumber),
    reservedSeats: Math.max(
      ...moments.map((moment) =>
        during
          .filter(({ endAt, startAt }) => startAt <= moment && moment < endAt)
          .reduce(
            (sum, { tableNumber }) => sum + (seats.get(tableNumber) ?? 0),
            0,
          ),
      ),
    ),
  };
};

export const maxReservablePartySize = ({
  combinations,
  tables,
}: {
  combinations: number[][];
  tables: DiningTableSize[];
}): number =>
  Math.max(
    0,
    ...[
      ...tables,
      ...combinations.map((tableNumbers) =>
        combine(
          tables.filter(({ tableNumber }) =>
            tableNumbers.includes(tableNumber),
          ),
        ),
      ),
    ]
      .map(({ maxPartySize }) => maxPartySize)
      .filter((seats) => isWithinOnlineSeats(seats, tables)),
  );

export const assignTables = ({
  combinations,
  occupiedTableNumbers,
  partySize,
  reservedSeats,
  tables,
}: {
  combinations: number[][];
  occupiedTableNumbers: number[];
  partySize: number;
  reservedSeats: number;
  tables: DiningTableSize[];
}): TableAssignment => {
  const byNumber = new Map(tables.map((table) => [table.tableNumber, table]));
  const occupied = new Set(occupiedTableNumbers);
  const isFree = (tableNumber: number) =>
    byNumber.has(tableNumber) && !occupied.has(tableNumber);
  const fits = ({ maxPartySize, minPartySize }: Candidate) =>
    minPartySize <= partySize && partySize <= maxPartySize;

  const singles = tables
    .filter(({ tableNumber }) => isFree(tableNumber))
    .map(({ maxPartySize, minPartySize, tableNumber }) => ({
      maxPartySize,
      minPartySize,
      tableNumbers: [tableNumber],
    }))
    .filter(fits)
    .sort(bySeatsThenNumbers);

  const combined = combinations
    .filter((tableNumbers) => tableNumbers.every(isFree))
    .map((tableNumbers) =>
      combine(tableNumbers.map((number) => byNumber.get(number)!)),
    )
    .filter(fits)
    .sort(bySeatsThenNumbers);

  const candidates = [...singles, ...combined];
  if (!candidates.length) return { reason: 'noTable' };

  const withinOnlineSeats = candidates.find(({ maxPartySize }) =>
    isWithinOnlineSeats(reservedSeats + maxPartySize, tables),
  );

  return withinOnlineSeats
    ? { tableNumbers: withinOnlineSeats.tableNumbers }
    : { reason: 'onlineSeatsFull' };
};
