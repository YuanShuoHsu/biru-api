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
    .map((tableNumbers) => {
      const members = tableNumbers.map((number) => byNumber.get(number)!);

      return {
        maxPartySize: members.reduce((sum, t) => sum + t.maxPartySize, 0),
        minPartySize: members.reduce((sum, t) => sum + t.minPartySize, 0),
        tableNumbers: [...tableNumbers].sort((a, b) => a - b),
      };
    })
    .filter(fits)
    .sort(bySeatsThenNumbers);

  const candidates = [...singles, ...combined];
  if (!candidates.length) return { reason: 'noTable' };

  const totalSeats = tables.reduce((sum, t) => sum + t.maxPartySize, 0);
  const withinOnlineSeats = candidates.find(
    ({ maxPartySize }) =>
      (reservedSeats + maxPartySize) * 100 <=
      totalSeats * ONLINE_RESERVABLE_SEAT_PERCENT,
  );

  return withinOnlineSeats
    ? { tableNumbers: withinOnlineSeats.tableNumbers }
    : { reason: 'onlineSeatsFull' };
};
