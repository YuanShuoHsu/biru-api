import { openingCalendar } from '../common/utils/opening-hours.js';
import {
  canTransition,
  estimateWaitMinutes,
  findGroup,
  formatTicketNumber,
  getAvailability,
  getHoldUntil,
  isOverdue,
  isRevert,
  WAITLIST_GROUPS,
  staleTicketCutoff,
} from './waitlist-rules.js';

const groups = WAITLIST_GROUPS;

describe('waitlist rules', () => {
  it('allows undoing a mistaken call, no-show, seat or cancel', () => {
    expect(canTransition('called', 'waiting')).toBe(true);
    expect(canTransition('cancelled', 'waiting')).toBe(true);
    expect(canTransition('noShow', 'called')).toBe(true);
    expect(canTransition('seated', 'called')).toBe(true);
    expect(isRevert('called', 'waiting')).toBe(true);
    expect(isRevert('noShow', 'called')).toBe(true);
    expect(isRevert('cancelled', 'waiting')).toBe(true);
    expect(isRevert('seated', 'called')).toBe(true);
    expect(isRevert('waiting', 'called')).toBe(false);
    expect(isRevert('called', 'called')).toBe(false);
    expect(canTransition('seated', 'waiting')).toBe(false);
    expect(canTransition('noShow', 'waiting')).toBe(false);
  });

  it('allows the staff flow and recalling', () => {
    expect(canTransition('waiting', 'called')).toBe(true);
    expect(canTransition('called', 'called')).toBe(true);
    expect(canTransition('called', 'seated')).toBe(true);
    expect(canTransition('called', 'noShow')).toBe(true);
    expect(canTransition('noShow', 'seated')).toBe(true);
    expect(canTransition('waiting', 'seated')).toBe(true);
  });

  it('rejects leaving an ended ticket or skipping before calling', () => {
    expect(canTransition('waiting', 'noShow')).toBe(false);
    expect(canTransition('cancelled', 'called')).toBe(false);
  });

  it('splits parties into brand-wide groups of 1–2, 3–4 and 5–10', () => {
    expect(WAITLIST_GROUPS).toEqual([
      { maxPartySize: 2, minPartySize: 1, prefix: 'A' },
      { maxPartySize: 4, minPartySize: 3, prefix: 'B' },
      { maxPartySize: 10, minPartySize: 5, prefix: 'C' },
    ]);
  });

  it('finds the group by party size', () => {
    expect(findGroup(groups, 1)?.prefix).toBe('A');
    expect(findGroup(groups, 4)?.prefix).toBe('B');
    expect(findGroup(groups, 10)?.prefix).toBe('C');
    expect(findGroup(groups, 11)).toBeUndefined();
  });

  it('pads the ticket number', () => {
    expect(formatTicketNumber('A', 7)).toBe('A007');
    expect(formatTicketNumber('B', 1234)).toBe('B1234');
  });

  it('holds a called ticket 10 minutes, or 20 once the guest keeps it', () => {
    const calledAt = new Date('2026-10-06T12:00:00Z');

    expect(
      getHoldUntil({ calledAt, confirmedAt: null, status: 'called' }),
    ).toEqual(new Date('2026-10-06T12:10:00Z'));
    expect(
      getHoldUntil({ calledAt, confirmedAt: calledAt, status: 'called' }),
    ).toEqual(new Date('2026-10-06T12:20:00Z'));
    expect(
      getHoldUntil({ calledAt, confirmedAt: null, status: 'noShow' }),
    ).toBeNull();
    expect(
      getHoldUntil({ calledAt: null, confirmedAt: null, status: 'waiting' }),
    ).toBeNull();
  });

  it('flags a called ticket as overdue once the hold passes', () => {
    const ticket = {
      calledAt: new Date('2026-10-07T05:00:00Z'),
      confirmedAt: null,
      status: 'called' as const,
    };

    expect(isOverdue(ticket, new Date('2026-10-07T05:09:59Z'))).toBe(false);
    expect(isOverdue(ticket, new Date('2026-10-07T05:10:00Z'))).toBe(true);
    expect(
      isOverdue(
        { ...ticket, confirmedAt: new Date('2026-10-07T05:05:00Z') },
        new Date('2026-10-07T05:19:59Z'),
      ),
    ).toBe(false);
    expect(
      isOverdue(
        { ...ticket, status: 'seated' },
        new Date('2026-10-07T06:00:00Z'),
      ),
    ).toBe(false);
  });

  it('stops taking numbers before closing and on a closed special day', () => {
    const calendar = openingCalendar('Mo-Su 10:00-20:00', [
      {
        openingHours: null,
        validFrom: '2026-09-01',
        validThrough: '2026-09-01',
      },
    ]);
    const at = (local: string) => new Date(`${local}+08:00`);

    expect(getAvailability(calendar, 60, at('2026-08-31T18:00'))).toEqual({
      cutoff: false,
      open: true,
    });
    expect(getAvailability(calendar, 60, at('2026-08-31T19:30'))).toEqual({
      cutoff: true,
      open: true,
    });
    expect(getAvailability(calendar, 60, at('2026-09-01T12:00'))).toEqual({
      cutoff: false,
      open: false,
    });
  });
});

describe('staleTicketCutoff', () => {
  it.each([
    [
      '週間公休的隔天',
      'Tu-Su 10:00-21:00',
      '2026-12-22T12:00',
      '2026-12-22T05:00',
    ],
    ['公休當天', 'Tu-Su 10:00-21:00', '2026-12-21T12:00', '2026-12-20T12:00'],
    [
      '午休分段',
      'Mo-Su 10:00-14:00,17:00-21:00',
      '2026-12-22T16:00',
      '2026-12-22T03:30',
    ],
    [
      '跨午夜營業中',
      'Mo-Su 18:00-02:00',
      '2026-12-22T01:00',
      '2026-12-21T10:00',
    ],
    [
      '打烊間隔只有一分鐘',
      'Mo-Su 00:00-23:59',
      '2026-12-22T00:00',
      '2026-12-21T21:00',
    ],
    ['沒填營業時間', null, '2026-12-22T12:00', '2026-12-21T12:00'],
  ])('%s', (_, openingHours, now, cutoff) => {
    expect(
      staleTicketCutoff(openingHours, [], new Date(`${now}:00+08:00`)),
    ).toEqual(new Date(`${cutoff}:00+08:00`));
  });
});

describe('estimateWaitMinutes', () => {
  const now = new Date('2026-10-06T04:00:00Z');
  const minutesAgo = (...minutes: number[]) =>
    minutes.map((minute) => new Date(now.getTime() - minute * 60_000));

  it('依最近兩小時的叫號速度推算，取到 5 分鐘', () => {
    expect(estimateWaitMinutes(minutesAgo(4, 15, 24), 2, now)).toBe(25);
    expect(estimateWaitMinutes(minutesAgo(1, 2, 3), 0, now)).toBe(5);
  });

  it('兩小時內叫號不到三次就不推算', () => {
    expect(estimateWaitMinutes(minutesAgo(4, 15), 2, now)).toBeNull();
    expect(estimateWaitMinutes(minutesAgo(4, 15, 130), 2, now)).toBeNull();
  });
});
