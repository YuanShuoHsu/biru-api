import {
  NO_SHOW_HISTORY_MONTHS,
  noShowPenalty,
  noShowPoints,
  noShowScore,
  noShowSuspendedUntil,
} from './no-show-penalty.js';

const at = (time: string) => new Date(`${time}+08:00`);
const incidents = (...entries: [string, number][]) =>
  entries.map(([time, points]) => ({ points, recordedAt: at(time) }));

describe('no-show points', () => {
  const startAt = at('2026-12-20T18:00:00');
  const cancelled = (
    cancelledAt: string,
    cancelReason: 'customer' | 'staff' | 'storeClosed' = 'customer',
  ) =>
    noShowPoints({
      cancelReason,
      cancelledAt: at(cancelledAt),
      startAt,
      status: 'cancelled',
    });

  it('counts a no-show as 1', () => {
    expect(
      noShowPoints({
        cancelReason: null,
        cancelledAt: null,
        startAt,
        status: 'noShow',
      }),
    ).toBe(1);
  });

  it('counts a customer cancelling within 60 minutes of the start as 0.5', () => {
    expect(cancelled('2026-12-20T16:59:59')).toBe(0);
    expect(cancelled('2026-12-20T17:00:00')).toBe(0.5);
    expect(cancelled('2026-12-20T18:05:00')).toBe(0.5);
  });

  it('never counts store or staff cancellations or kept reservations', () => {
    expect(cancelled('2026-12-20T17:30:00', 'storeClosed')).toBe(0);
    expect(cancelled('2026-12-20T17:30:00', 'staff')).toBe(0);
    for (const status of ['booked', 'seated'] as const)
      expect(
        noShowPoints({
          cancelReason: null,
          cancelledAt: null,
          startAt,
          status,
        }),
      ).toBe(0);
  });
});

describe('no-show score', () => {
  it('adds up the incidents of the last 12 months', () => {
    const history = incidents(
      ['2025-12-20T12:00:00', 1],
      ['2025-12-20T12:00:01', 0.5],
      ['2026-06-01T12:00:00', 0.5],
    );

    expect(noShowScore(history, at('2026-12-20T12:00:00'))).toBe(1);
    expect(noShowScore(history, at('2026-12-20T11:59:59'))).toBe(2);
  });
});

describe('no-show penalty', () => {
  const penaltyAfter = (scores: number[], points: number) =>
    noShowPenalty(
      scores.map((score, index) => ({
        points: score,
        recordedAt: at(`2026-0${index + 1}-01T12:00:00`),
      })),
      { points, recordedAt: at('2026-11-01T12:00:00') },
    );

  it('sends a reminder once the score reaches 1, including two late cancellations', () => {
    expect(penaltyAfter([], 1)).toEqual({
      reminder: true,
      score: 1,
      suspensionMonths: 0,
    });
    expect(penaltyAfter([0.5], 0.5)).toEqual({
      reminder: true,
      score: 1,
      suspensionMonths: 0,
    });
    expect(penaltyAfter([], 0.5)).toEqual({
      reminder: false,
      score: 0.5,
      suspensionMonths: 0,
    });
    expect(penaltyAfter([1], 0.5)).toEqual({
      reminder: false,
      score: 1.5,
      suspensionMonths: 0,
    });
  });

  it('suspends for 1 month when the score reaches 2', () => {
    expect(penaltyAfter([1, 0.5], 0.5)).toEqual({
      reminder: false,
      score: 2,
      suspensionMonths: 1,
    });
    expect(penaltyAfter([1], 1).suspensionMonths).toBe(1);
    expect(penaltyAfter([1, 1], 0.5).suspensionMonths).toBe(0);
  });

  it('suspends for 3 months each time the score reaches another whole count from 3', () => {
    expect(penaltyAfter([1, 1, 0.5], 0.5).suspensionMonths).toBe(3);
    expect(penaltyAfter([1, 1], 1).suspensionMonths).toBe(3);
    expect(penaltyAfter([1, 1, 1], 0.5).suspensionMonths).toBe(0);
    expect(penaltyAfter([1, 1, 1], 1).suspensionMonths).toBe(3);
    expect(penaltyAfter([1, 1, 1, 1, 1], 1).suspensionMonths).toBe(3);
  });

  it('ignores incidents older than 12 months', () => {
    expect(
      noShowPenalty(incidents(['2025-10-31T12:00:00', 1]), {
        points: 1,
        recordedAt: at('2026-11-01T12:00:00'),
      }),
    ).toEqual({ reminder: true, score: 1, suspensionMonths: 0 });
  });
});

describe('no-show suspension', () => {
  it('needs 15 months of history: the 12-month window plus the longest suspension', () => {
    expect(NO_SHOW_HISTORY_MONTHS).toBe(15);
  });

  it('suspends for 1 month from the incident that reached 2', () => {
    const history = incidents(
      ['2026-01-10T19:00:00', 1],
      ['2026-03-05T19:00:00', 1],
    );

    expect(noShowSuspendedUntil(history, at('2026-03-06T00:00:00'))).toEqual(
      at('2026-04-05T19:00:00'),
    );
    expect(noShowSuspendedUntil(history, at('2026-04-05T19:00:00'))).toBeNull();
  });

  it('suspends for 3 months from each later incident', () => {
    const history = incidents(
      ['2026-01-10T19:00:00', 1],
      ['2026-03-05T19:00:00', 1],
      ['2026-05-01T19:00:00', 1],
    );

    expect(noShowSuspendedUntil(history, at('2026-05-02T00:00:00'))).toEqual(
      at('2026-08-01T19:00:00'),
    );
  });

  it('ends on the last day of a shorter month', () => {
    const history = incidents(
      ['2026-01-10T19:00:00', 1],
      ['2026-01-31T19:00:00', 1],
    );

    expect(noShowSuspendedUntil(history, at('2026-02-01T00:00:00'))).toEqual(
      at('2026-02-28T19:00:00'),
    );
  });

  it('is not suspended below a score of 2', () => {
    expect(
      noShowSuspendedUntil(
        incidents(['2026-01-10T19:00:00', 1], ['2026-03-05T19:00:00', 0.5]),
        at('2026-03-06T00:00:00'),
      ),
    ).toBeNull();
  });
});
