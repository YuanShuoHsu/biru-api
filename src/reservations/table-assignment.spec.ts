import { assignTables } from './table-assignment.js';

const tables = [
  { maxPartySize: 2, minPartySize: 1, tableNumber: 1 },
  { maxPartySize: 2, minPartySize: 1, tableNumber: 2 },
  { maxPartySize: 4, minPartySize: 2, tableNumber: 3 },
  { maxPartySize: 6, minPartySize: 3, tableNumber: 4 },
  { maxPartySize: 2, minPartySize: 2, tableNumber: 5 },
  { maxPartySize: 4, minPartySize: 1, tableNumber: 6 },
];
const totalSeats = 20;

const assign = (
  partySize: number,
  {
    combinations = [],
    occupiedTableNumbers = [],
    reservedSeats = 0,
  }: {
    combinations?: number[][];
    occupiedTableNumbers?: number[];
    reservedSeats?: number;
  } = {},
) =>
  assignTables({
    combinations,
    occupiedTableNumbers,
    partySize,
    reservedSeats,
    tables,
  });

describe('table assignment', () => {
  it('prefers the single table whose seats are closest to the party size', () => {
    expect(assign(2)).toEqual({ tableNumbers: [5] });
    expect(assign(3)).toEqual({ tableNumbers: [3] });
    expect(assign(5)).toEqual({ tableNumbers: [4] });
  });

  it('seats a single diner at the smallest table that takes one', () => {
    expect(assign(1)).toEqual({ tableNumbers: [1] });
    expect(assign(1, { occupiedTableNumbers: [1, 2] })).toEqual({
      tableNumbers: [6],
    });
  });

  it('skips tables whose minimum is above the party size', () => {
    expect(assign(1, { occupiedTableNumbers: [1, 2, 6] })).toEqual({
      reason: 'noTable',
    });
  });

  it('combines tables only when no single table fits', () => {
    const combinations = [
      [3, 6],
      [1, 2],
      [3, 4],
    ];

    expect(assign(4, { combinations })).toEqual({ tableNumbers: [3] });
    expect(assign(8, { combinations })).toEqual({ tableNumbers: [3, 6] });
    expect(assign(8, { combinations, occupiedTableNumbers: [6] })).toEqual({
      tableNumbers: [3, 4],
    });
    expect(assign(8, { combinations, occupiedTableNumbers: [4, 6] })).toEqual({
      reason: 'noTable',
    });
  });

  it('seats a party below the summed minimums at combined tables', () => {
    expect(
      assignTables({
        combinations: [[1, 2]],
        occupiedTableNumbers: [],
        partySize: 3,
        reservedSeats: 0,
        tables: [
          { maxPartySize: 2, minPartySize: 2, tableNumber: 1 },
          { maxPartySize: 2, minPartySize: 2, tableNumber: 2 },
          { maxPartySize: 6, minPartySize: 5, tableNumber: 3 },
        ],
      }),
    ).toEqual({ tableNumbers: [1, 2] });
  });

  it('keeps half of all seats for walk-ins', () => {
    expect(assign(2, { reservedSeats: totalSeats / 2 - 2 })).toEqual({
      tableNumbers: [5],
    });
    expect(assign(2, { reservedSeats: totalSeats / 2 - 1 })).toEqual({
      reason: 'onlineSeatsFull',
    });
  });

  it('falls back to a smaller combination when the single table would pass the online share', () => {
    expect(
      assign(4, {
        combinations: [[1, 2]],
        occupiedTableNumbers: [3, 6],
        reservedSeats: 5,
      }),
    ).toEqual({ tableNumbers: [1, 2] });
  });
});
