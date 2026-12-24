import { createHash } from 'crypto';

import { EventEmitter2 } from '@nestjs/event-emitter';
import { I18nContext } from 'nestjs-i18n';

import type { SpecialOpeningHours } from '../common/utils/opening-hours.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import {
  issueWaitlistQrSession,
  verifyWaitlistQrSession,
  waitlistQrToken,
} from './waitlist-qr-token.js';
import { WaitlistService } from './waitlist.service.js';

const QR_SECRET = 'qr-secret';
const ALWAYS_OPEN = null;
const NEVER_OPEN = 'Mo 00:00-00:01';
// 假時鐘是週二 12:00（台北），距打烊 30 分鐘
const CLOSING_SOON = 'Tu 09:00-12:30';

const createService = ({
  openingHours = ALWAYS_OPEN,
  qrSecret = QR_SECRET,
  specialHours = [],
  tableNumbers = [1, 2],
  ticket,
}: {
  openingHours?: string | null;
  qrSecret?: string;
  specialHours?: SpecialOpeningHours[];
  tableNumbers?: number[];
  ticket?: Record<string, unknown>;
}) => {
  const db = {
    query: {
      diningTable: {
        findMany: vi
          .fn()
          .mockResolvedValue(
            tableNumbers.map((tableNumber) => ({ tableNumber })),
          ),
      },
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: 'org', openingHours }),
      },
      organizationQrSecret: {
        findFirst: vi.fn().mockResolvedValue({ secret: qrSecret }),
      },
      organizationSpecialHours: {
        findMany: vi.fn().mockResolvedValue(specialHours),
      },
      waitlistTicket: { findFirst: vi.fn().mockResolvedValue(ticket) },
    },
    transaction: vi.fn(),
    update: vi.fn(),
  };

  return {
    db,
    service: new WaitlistService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
      new OrderQrService(db as unknown as DrizzleDB),
    ),
  };
};

const dto = { name: '王小明', partySize: 2, phoneNumber: '+886912345678' };

describe('WaitlistService.createTicket', () => {
  let qrSession: string;

  beforeAll(() => {
    vi.useFakeTimers({ now: new Date('2026-10-06T04:00:00Z') });
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    qrSession = issueWaitlistQrSession('org', QR_SECRET).value;
  });

  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([
    ['waitlistDisabled', [], ALWAYS_OPEN],
    ['waitlistClosed', [1], NEVER_OPEN],
    ['waitlistCutoff', [1], CLOSING_SOON],
  ])(
    'rejects with %s before asking for a QR session',
    async (code, tableNumbers, openingHours) => {
      const { db, service } = createService({ openingHours, tableNumbers });

      await expect(
        service.createTicket('slug', dto, null, 'zh-TW', null, false),
      ).rejects.toThrow(code);
      expect(db.transaction).not.toHaveBeenCalled();
    },
  );

  it('rejects with waitlistClosed on a closed special day', async () => {
    const { db, service } = createService({
      specialHours: [
        {
          openingHours: null,
          validFrom: '2026-10-06',
          validThrough: '2026-10-06',
        },
      ],
    });

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', null, false, qrSession),
    ).rejects.toThrow('waitlistClosed');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it.each(['Tu 09:00-13:00', 'Tu 09:00-15:00'])(
    'lets customers in at least 60 minutes before closing (%s)',
    async (openingHours) => {
      const { db, service } = createService({ openingHours });
      db.transaction.mockRejectedValue(new Error('reached transaction'));

      await expect(
        service.createTicket(
          'slug',
          dto,
          null,
          'zh-TW',
          null,
          false,
          qrSession,
        ),
      ).rejects.toThrow('reached transaction');
    },
  );

  it('rejects a party size outside every group', async () => {
    const { service } = createService({});

    await expect(
      service.createTicket(
        'slug',
        { ...dto, partySize: 11 },
        null,
        'zh-TW',
        null,
        false,
        qrSession,
      ),
    ).rejects.toThrow('waitlistPartySizeUnavailable');
  });

  it.each([
    ['no session', undefined, () => undefined],
    [
      'a tampered session',
      undefined,
      () => `${qrSession.split('.')[0]}.forged`,
    ],
    [
      "another organization's session",
      undefined,
      () => issueWaitlistQrSession('other-org', QR_SECRET).value,
    ],
    [
      'an expired session',
      undefined,
      () => {
        vi.setSystemTime(new Date('2026-10-06T01:59:00Z'));
        const value = issueWaitlistQrSession('org', QR_SECRET).value;
        vi.setSystemTime(new Date('2026-10-06T04:00:00Z'));
        return value;
      },
    ],
    [
      'a session signed before the secret was rotated',
      'rotated-secret',
      () => qrSession,
    ],
  ])('rejects a guest with %s', async (_, qrSecret, value) => {
    const { db, service } = createService({ qrSecret });

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', null, false, value()),
    ).rejects.toThrow('waitlistQrRequired');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('accepts a session signed with the rotated secret', async () => {
    const { db, service } = createService({
      qrSecret: 'rotated-secret',
    });
    db.transaction.mockRejectedValue(new Error('reached transaction'));

    await expect(
      service.createTicket(
        'slug',
        dto,
        null,
        'zh-TW',
        null,
        false,
        issueWaitlistQrSession('org', 'rotated-secret').value,
      ),
    ).rejects.toThrow('reached transaction');
  });

  it.each([
    ['another store’s', { organizationId: 'other-org', purpose: 'waitlist' }],
    ['an ordering', { organizationId: 'org', purpose: 'order' }],
  ] as const)('rejects %s tablet even with a session', async (_, tablet) => {
    const { db, service } = createService({});

    await expect(
      service.createTicket(
        'slug',
        dto,
        null,
        'zh-TW',
        null,
        false,
        qrSession,
        tablet as PairedTablet,
      ),
    ).rejects.toMatchObject({
      response: { code: 'tabletPurposeNotAllowed' },
    });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['takes a ticket without a session', ALWAYS_OPEN, 'reached transaction'],
    ['still stops outside opening hours', NEVER_OPEN, 'waitlistClosed'],
    ['still stops before closing', CLOSING_SOON, 'waitlistCutoff'],
  ])('waitlist tablet %s', async (_, openingHours, message) => {
    const { db, service } = createService({ openingHours });
    db.transaction.mockRejectedValue(new Error('reached transaction'));

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', null, false, undefined, {
        organizationId: 'org',
        purpose: 'waitlist',
      } as PairedTablet),
    ).rejects.toThrow(message);
  });

  it('replays an existing ticket without a session', async () => {
    const { db, service } = createService({
      ticket: {
        calledAt: null,
        confirmedAt: null,
        id: 't',
        number: 1,
        organizationId: 'org',
        prefix: 'A',
        status: 'called',
      },
    });

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', 'key', false),
    ).resolves.toMatchObject({ id: 't', ticketNumber: 'A001' });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['the same request', dto, 'resolves'],
    ['a different request', { ...dto, partySize: 3 }, 'rejects'],
  ] as const)(
    'replays a ticket for %s with the same key',
    async (_, retried, outcome) => {
      const fingerprint = createHash('sha256')
        .update(JSON.stringify(dto))
        .digest('hex');
      const { service } = createService({
        ticket: {
          calledAt: null,
          confirmedAt: null,
          id: 't',
          idempotencyFingerprint: fingerprint,
          number: 1,
          organizationId: 'org',
          prefix: 'A',
          status: 'called',
        },
      });

      const result = service.createTicket(
        'slug',
        retried,
        null,
        'zh-TW',
        'key',
        false,
      );

      if (outcome === 'resolves')
        await expect(result).resolves.toMatchObject({ id: 't' });
      else
        await expect(result).rejects.toMatchObject({
          message: 'waitlistIdempotencyConflict',
          response: expect.objectContaining({ ticketId: 't' }),
          status: 409,
        });
    },
  );

  it('stamps the queue time and the service date once the store lock is held, so a ticket that waited for the lock queues behind the numbers issued before it and is dated by the day it got them', async () => {
    const { db, service } = createService({});
    const lockedAt = new Date('2026-10-06T16:00:01Z');
    const values = vi.fn((row: Record<string, unknown>) => ({
      returning: () => Promise.resolve([{ ...row, status: 'waiting' }]),
    }));
    const tx = {
      query: {
        waitlistTicket: { findFirst: vi.fn().mockResolvedValue(undefined) },
      },
      select: () => ({
        from: () => ({
          where: () =>
            Object.assign(Promise.resolve([{ value: 1 }]), {
              for: () => {
                vi.setSystemTime(lockedAt);
                return Promise.resolve([]);
              },
            }),
        }),
      }),
      insert: () => ({ values }),
    };
    db.query.waitlistTicket.findFirst.mockResolvedValue(undefined);
    db.transaction.mockImplementation((run: (t: typeof tx) => unknown) =>
      run(tx),
    );
    Object.assign(db, {
      select: () => ({
        from: () => ({ where: () => Promise.resolve([{ value: 0 }]) }),
      }),
    });

    vi.setSystemTime(new Date('2026-10-06T15:59:59Z'));
    await service.createTicket('slug', dto, null, 'zh-TW', null, true);
    vi.setSystemTime(new Date('2026-10-06T04:00:00Z'));

    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        askedAt: lockedAt,
        createdAt: lockedAt,
        number: 2,
        serviceDate: '2026-10-07',
      }),
    );
  });

  it('replays a ticket recorded without a fingerprint for any request', async () => {
    const { service } = createService({
      ticket: {
        calledAt: null,
        confirmedAt: null,
        id: 't',
        idempotencyFingerprint: null,
        number: 1,
        organizationId: 'org',
        prefix: 'A',
        status: 'called',
      },
    });

    await expect(
      service.createTicket(
        'slug',
        { ...dto, partySize: 3 },
        null,
        'zh-TW',
        'key',
        false,
      ),
    ).resolves.toMatchObject({ id: 't' });
  });
});

describe('WaitlistService.createTicket by staff', () => {
  beforeAll(() => {
    vi.useFakeTimers({ now: new Date('2026-10-06T04:00:00Z') });
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  it.each([
    ['closed', NEVER_OPEN],
    ['cutoff', CLOSING_SOON],
  ])('passes the %s check through to numbering', async (_, openingHours) => {
    const { db, service } = createService({ openingHours });
    db.transaction.mockRejectedValue(new Error('reached transaction'));

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', null, true),
    ).rejects.toThrow('reached transaction');
  });

  it('does not require a QR session', async () => {
    const { db, service } = createService({});
    db.transaction.mockRejectedValue(new Error('reached transaction'));

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', null, true),
    ).rejects.toThrow('reached transaction');
    expect(db.query.organizationQrSecret.findFirst).not.toHaveBeenCalled();
    expect(db.query.organizationSpecialHours.findMany).not.toHaveBeenCalled();
  });

  it('still rejects when the store has no dine-in tables', async () => {
    const { service } = createService({ tableNumbers: [] });

    await expect(
      service.createTicket('slug', dto, null, 'zh-TW', null, true),
    ).rejects.toThrow('waitlistDisabled');
  });
});

describe('WaitlistService.cancelTicket', () => {
  it('refuses to cancel a ticket that has ended', async () => {
    const { service } = createService({
      ticket: { id: 't', organizationId: 'org', status: 'seated' },
    });

    await expect(service.cancelTicket('slug', 't')).rejects.toThrow(
      'waitlistTransitionInvalid',
    );
  });
});

describe('WaitlistService.confirmTicket', () => {
  it.each(['noShow', 'seated', 'cancelled', 'expired'])(
    'refuses to confirm a %s ticket',
    async (status) => {
      const { db, service } = createService({
        ticket: { id: 't', organizationId: 'org', status },
      });

      await expect(service.confirmTicket('slug', 't')).rejects.toThrow(
        'waitlistTransitionInvalid',
      );
      expect(db.update).not.toHaveBeenCalled();
    },
  );

  it('returns an already confirmed ticket without writing again', async () => {
    const confirmedAt = new Date('2026-10-06T12:01:00Z');
    const { db, service } = createService({
      ticket: {
        calledAt: new Date('2026-10-06T12:00:00Z'),
        confirmedAt,
        id: 't',
        number: 3,
        organizationId: 'org',
        prefix: 'A',
        status: 'called',
      },
    });

    await expect(service.confirmTicket('slug', 't')).resolves.toMatchObject({
      confirmedAt,
      holdUntil: new Date('2026-10-06T12:20:00Z'),
      ticketNumber: 'A003',
    });
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('WaitlistService.confirmTicket before the call', () => {
  it('keeps a waiting ticket in line with its place ahead', async () => {
    const ticket = {
      calledAt: null,
      confirmedAt: null,
      id: 't',
      number: 4,
      organizationId: 'org',
      prefix: 'A',
      status: 'waiting',
    };
    const confirmedAt = new Date('2026-10-06T04:00:00Z');
    const set = vi.fn((values: Record<string, unknown>) => ({
      where: () => ({
        returning: () => Promise.resolve([{ ...ticket, ...values }]),
      }),
    }));
    const { db, service } = createService({ ticket });
    db.update.mockReturnValue({ set });
    vi.spyOn(
      service as unknown as { countAhead: () => Promise<number> },
      'countAhead',
    ).mockResolvedValue(2);
    vi.useFakeTimers({ now: confirmedAt, toFake: ['Date'] });

    await expect(service.confirmTicket('slug', 't')).resolves.toMatchObject({
      aheadCount: 2,
      confirmedAt,
      holdUntil: null,
      status: 'waiting',
    });
    expect(set).toHaveBeenCalledWith({ confirmedAt });
    vi.useRealTimers();
  });
});

describe('WaitlistService.transitionTicket', () => {
  beforeAll(() => {
    vi.useFakeTimers({
      now: new Date('2026-10-06T04:00:00Z'),
      toFake: ['Date'],
    });
  });

  afterAll(() => {
    vi.useRealTimers();
  });

  const transition = (
    from: string,
    to: 'called' | 'waiting' = 'called',
    queued?: { id: string },
    phoneNumber: string | null = '+886912345678',
    prefix = 'A',
    ended: { endedAt: Date; serviceDate: string } = {
      endedAt: new Date('2026-10-06T03:00:00Z'),
      serviceDate: '2026-10-06',
    },
    confirmedAt = new Date('2026-10-06T12:01:00Z'),
  ) => {
    const ticket = {
      ...ended,
      calledAt: new Date('2026-10-06T12:00:00Z'),
      confirmedAt,
      id: 't',
      number: 3,
      organizationId: 'org',
      partySize: 2,
      phoneNumber,
      prefix,
      status: from,
    };
    const set = vi.fn((values: Record<string, unknown>) => ({
      where: () => ({
        returning: () => Promise.resolve([{ ...ticket, ...values }]),
      }),
    }));
    const lock = vi.fn(() => Promise.resolve([]));
    const findQueued = vi.fn().mockResolvedValue(queued);
    const tx = {
      query: {
        waitlistTicket: { findFirst: findQueued },
      },
      select: () => ({ from: () => ({ where: () => ({ for: lock }) }) }),
      update: () => ({ set }),
    };
    const { db, service } = createService({ ticket });
    db.transaction.mockImplementation((run: (t: typeof tx) => unknown) =>
      run(tx),
    );
    vi.spyOn(
      service as unknown as { countAhead: () => Promise<number> },
      'countAhead',
    ).mockResolvedValue(0);

    return {
      findQueued,
      lock,
      result: service.transitionTicket('slug', 't', to),
      set,
    };
  };

  it.each([
    ['cancelled', 'waiting'],
    ['noShow', 'called'],
    ['seated', 'called'],
  ] as const)(
    'refuses to revert a %s ticket while its phone is queued on another ticket',
    async (from, to) => {
      const { lock, result, set } = transition(from, to, { id: 'other' });

      await expect(result).rejects.toThrow('waitlistPhoneInQueue');
      expect(lock).toHaveBeenCalledWith('update');
      expect(set).not.toHaveBeenCalled();
    },
  );

  it('reverts a cancelled ticket when its phone is not queued', async () => {
    const { result, set } = transition('cancelled', 'waiting');

    await expect(result).resolves.toMatchObject({ status: 'waiting' });
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ cancelReason: null, status: 'waiting' }),
    );
  });

  it('reverts a ticket whose phone was erased without checking the queue', async () => {
    const { findQueued, result } = transition(
      'cancelled',
      'waiting',
      { id: 'other' },
      null,
    );

    await expect(result).resolves.toMatchObject({ status: 'waiting' });
    expect(findQueued).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelled', 'waiting'],
    ['noShow', 'called'],
    ['seated', 'called'],
  ] as const)(
    'refuses to revert a %s ticket whose party size now falls in another group',
    async (from, to) => {
      const { result, set } = transition(from, to, undefined, undefined, 'B');

      await expect(result).rejects.toThrow('waitlistGroupChanged');
      expect(set).not.toHaveBeenCalled();
    },
  );

  it('refuses a ticket whose phone was erased when its group changed', async () => {
    const { result, set } = transition(
      'cancelled',
      'waiting',
      undefined,
      null,
      'B',
    );

    await expect(result).rejects.toThrow('waitlistGroupChanged');
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    ['cancelled', 'waiting'],
    ['noShow', 'called'],
    ['seated', 'called'],
  ] as const)(
    'refuses to revert a %s ticket that ended before today’s midnight and is no longer on the board',
    async (from, to) => {
      const { lock, result, set } = transition(
        from,
        to,
        undefined,
        undefined,
        undefined,
        {
          endedAt: new Date('2026-10-05T15:59:59.999Z'),
          serviceDate: '2026-10-05',
        },
      );

      await expect(result).rejects.toThrow('waitlistTicketOffBoard');
      expect(lock).toHaveBeenCalledWith('update');
      expect(set).not.toHaveBeenCalled();
    },
  );

  it('reverts a ticket from yesterday that ended at today’s midnight and is still on the board', async () => {
    const { result } = transition(
      'seated',
      'called',
      undefined,
      undefined,
      undefined,
      {
        endedAt: new Date('2026-10-05T16:00:00Z'),
        serviceDate: '2026-10-05',
      },
    );

    await expect(result).resolves.toMatchObject({ status: 'called' });
  });

  it('does not lock the store for a transition within the queue', async () => {
    const { lock, result } = transition('called', 'waiting');

    await expect(result).resolves.toMatchObject({ status: 'waiting' });
    expect(lock).not.toHaveBeenCalled();
  });

  it('clears the confirmation when a called ticket is called again', async () => {
    const { result, set } = transition('called');

    await expect(result).resolves.toMatchObject({ confirmedAt: null });
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ confirmedAt: null, status: 'called' }),
    );
  });

  it.each([
    [
      'keeps the hold the party asked for before the call',
      '2026-10-06T11:50:00Z',
      true,
    ],
    [
      'clears the confirmation the party gave after the call',
      '2026-10-06T12:01:00Z',
      false,
    ],
  ] as const)(
    'when a called ticket is put back to waiting, %s',
    async (_, confirmedAt, kept) => {
      const { result } = transition(
        'called',
        'waiting',
        undefined,
        undefined,
        undefined,
        undefined,
        new Date(confirmedAt),
      );

      await expect(result).resolves.toMatchObject({
        confirmedAt: kept ? new Date(confirmedAt) : null,
        status: 'waiting',
      });
    },
  );

  it('clears the confirmation when a cancelled ticket is put back to waiting', async () => {
    const { result, set } = transition('cancelled', 'waiting');

    await expect(result).resolves.toMatchObject({ confirmedAt: null });
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ confirmedAt: null, status: 'waiting' }),
    );
  });

  it('keeps the confirmation a waiting ticket made before it is called', async () => {
    const { result, set } = transition('waiting');

    await expect(result).resolves.toMatchObject({
      confirmedAt: new Date('2026-10-06T12:01:00Z'),
      status: 'called',
    });
    expect(set.mock.calls[0][0]).not.toHaveProperty('confirmedAt');
  });

  it('keeps the confirmation when a seated ticket is reverted to called', async () => {
    const { result, set } = transition('seated');

    await expect(result).resolves.toMatchObject({
      confirmedAt: new Date('2026-10-06T12:01:00Z'),
    });
    expect(set.mock.calls[0][0]).not.toHaveProperty('confirmedAt');
  });

  it('clears the confirmation when a skipped ticket is called again', async () => {
    const { result } = transition('noShow');

    await expect(result).resolves.toMatchObject({
      confirmedAt: null,
      status: 'called',
    });
  });
});

describe('WaitlistService.getPublicStatusByOrganizationId', () => {
  const selectReturning = (rows: unknown[]) =>
    vi.fn(() => ({
      from: () => ({ where: () => ({ orderBy: () => Promise.resolve(rows) }) }),
    }));

  it('shows the latest called number and waiting count per group', async () => {
    const { db, service } = createService({});
    Object.assign(db, {
      select: selectReturning([
        { calledAt: null, number: 5, prefix: 'A', status: 'waiting' },
        { calledAt: null, number: 6, prefix: 'A', status: 'waiting' },
        {
          calledAt: new Date('2026-10-06T04:10:00Z'),
          number: 4,
          prefix: 'A',
          status: 'called',
        },
        {
          calledAt: new Date('2026-10-06T04:00:00Z'),
          number: 3,
          prefix: 'A',
          status: 'seated',
        },
      ]),
    });

    await expect(
      service.getPublicStatusByOrganizationId('org'),
    ).resolves.toMatchObject({
      enabled: true,
      groups: [
        { currentTicketNumber: 'A004', prefix: 'A', waitingCount: 2 },
        { currentTicketNumber: null, prefix: 'B', waitingCount: 0 },
        { currentTicketNumber: null, prefix: 'C', waitingCount: 0 },
      ],
    });
  });

  it('lists up to five numbers still on call per group, latest first', async () => {
    const { db, service } = createService({});
    const calledAt = (minute: number) =>
      new Date(`2026-10-06T04:${String(minute).padStart(2, '0')}:00Z`);
    Object.assign(db, {
      select: selectReturning([
        { calledAt: calledAt(50), number: 14, prefix: 'A', status: 'seated' },
        { calledAt: calledAt(45), number: 13, prefix: 'A', status: 'called' },
        { calledAt: calledAt(40), number: 12, prefix: 'A', status: 'called' },
        { calledAt: calledAt(35), number: 11, prefix: 'A', status: 'noShow' },
        { calledAt: calledAt(30), number: 10, prefix: 'A', status: 'called' },
        { calledAt: calledAt(25), number: 9, prefix: 'A', status: 'called' },
        { calledAt: calledAt(20), number: 8, prefix: 'A', status: 'called' },
        { calledAt: calledAt(15), number: 7, prefix: 'A', status: 'called' },
        { calledAt: calledAt(10), number: 1, prefix: 'B', status: 'seated' },
        { calledAt: null, number: 15, prefix: 'A', status: 'waiting' },
        { calledAt: null, number: 2, prefix: 'B', status: 'waiting' },
      ]),
    });

    await expect(
      service.getPublicStatusByOrganizationId('org'),
    ).resolves.toMatchObject({
      groups: [
        {
          calledTicketNumbers: ['A013', 'A012', 'A010', 'A009', 'A008'],
          currentTicketNumber: 'A014',
          prefix: 'A',
        },
        { calledTicketNumbers: [], currentTicketNumber: 'B001', prefix: 'B' },
        { calledTicketNumbers: [], currentTicketNumber: null, prefix: 'C' },
      ],
    });
  });

  it("applies and returns today's special hours only", async () => {
    vi.useFakeTimers({ now: new Date('2026-10-06T04:00:00Z') });
    const today = {
      id: 'today',
      note: '颱風停業',
      openingHours: null,
      validFrom: '2026-10-06',
      validThrough: '2026-10-06',
    };
    const { db, service } = createService({
      specialHours: [
        {
          id: 'yesterday',
          note: null,
          openingHours: null,
          validFrom: '2026-10-05',
          validThrough: '2026-10-05',
        },
        today,
      ] as SpecialOpeningHours[],
    });
    Object.assign(db, { select: selectReturning([]) });

    await expect(
      service.getPublicStatusByOrganizationId('org'),
    ).resolves.toMatchObject({ open: false, specialHours: [today] });
    vi.useRealTimers();
  });

  it('rejects an unknown organization', async () => {
    const { db, service } = createService({});
    db.query.organization.findFirst.mockResolvedValue(undefined);
    Object.assign(db, { select: selectReturning([]) });

    await expect(
      service.getPublicStatusByOrganizationId('missing'),
    ).rejects.toMatchObject({
      response: { code: 'organizationNotFound' },
      status: 404,
    });
  });
});

describe('WaitlistService.getTicket', () => {
  it('combines the hold deadline, queue position and current number', async () => {
    const { db, service } = createService({
      ticket: {
        calledAt: new Date('2026-10-06T12:00:00Z'),
        confirmedAt: null,
        id: 't',
        number: 3,
        organizationId: 'org',
        prefix: 'A',
        status: 'called',
      },
    });
    Object.assign(db, {
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: () => Promise.resolve([{ number: 4, prefix: 'A' }]),
            }),
          }),
        }),
      })),
    });

    await expect(service.getTicket('slug', 't')).resolves.toMatchObject({
      aheadCount: 0,
      currentTicketNumber: 'A004',
      holdUntil: new Date('2026-10-06T12:10:00Z'),
      ticketNumber: 'A003',
    });
  });

  it('rejects a missing ticket with a coded, translated 404', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (key: string) => `translated:${key}`,
    } as unknown as I18nContext);
    const { service } = createService({});

    await expect(service.getTicket('slug', 'missing')).rejects.toMatchObject({
      response: {
        code: 'waitlistTicketNotFound',
        message: 'translated:common.waitlist.guest.waitlistTicketNotFound',
      },
      status: 404,
    });
    await expect(
      service.transitionTicket('slug', 'missing', 'seated'),
    ).rejects.toMatchObject({
      response: {
        message: 'translated:common.waitlist.staff.waitlistTicketNotFound',
      },
    });
    vi.restoreAllMocks();
  });
});

describe('WaitlistService.scanQr', () => {
  beforeEach(() => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const withOrgRows = (rows: unknown[]) => {
    const { db, service } = createService({});
    const query = {
      from: () => query,
      innerJoin: () => query,
      leftJoin: () => query,
      limit: () => Promise.resolve(rows),
      where: () => query,
    };
    Object.assign(db, { select: vi.fn(() => query) });
    return service;
  };

  it('issues a session and redirects an old slug to the current one', async () => {
    const service = withOrgRows([
      { id: 'org', secret: QR_SECRET, slug: 'shop' },
    ]);

    const scanned = await service.scanQr(
      'old-shop',
      waitlistQrToken('org', QR_SECRET),
    );

    expect(scanned?.slug).toBe('shop');
    expect(
      verifyWaitlistQrSession('org', QR_SECRET, scanned?.issued?.value),
    ).not.toBeNull();
  });

  it('refuses a token signed with a rotated-out secret', async () => {
    const service = withOrgRows([
      { id: 'org', secret: 'new-secret', slug: 'shop' },
    ]);

    await expect(
      service.scanQr('shop', waitlistQrToken('org', QR_SECRET)),
    ).resolves.toEqual({ issued: null, slug: 'shop' });
  });

  it('redirects without a session when the token is missing', async () => {
    const service = withOrgRows([
      { id: 'org', secret: QR_SECRET, slug: 'shop' },
    ]);

    await expect(service.scanQr('shop', undefined)).resolves.toEqual({
      issued: null,
      slug: 'shop',
    });
  });

  it('returns null for an unknown organization', async () => {
    await expect(withOrgRows([]).scanQr('missing', 'x')).resolves.toBeNull();
  });
});

describe('WaitlistService.emitNewlyOverdue', () => {
  const calledAt = new Date('2026-10-06T03:00:00Z');

  const run = (tickets: Record<string, unknown>[], since: Date, now: Date) => {
    vi.useFakeTimers({ now });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { db, service } = createService({});
    Object.assign(db, {
      select: () => ({
        from: () => ({ where: () => Promise.resolve(tickets) }),
      }),
    });
    const emit = vi.spyOn(
      (service as unknown as { eventEmitter: EventEmitter2 }).eventEmitter,
      'emit',
    );

    return { db, emit, result: service.emitNewlyOverdue(since) };
  };

  it('叫號後未保留的號碼牌滿 10 分鐘時推送看板更新，不改狀態', async () => {
    const { db, emit, result } = run(
      [
        {
          calledAt,
          confirmedAt: null,
          organizationId: 'org',
          status: 'called',
        },
      ],
      new Date('2026-10-06T03:09:30Z'),
      new Date('2026-10-06T03:10:30Z'),
    );

    await result;
    expect(emit).toHaveBeenCalledOnce();
    expect(emit.mock.calls[0][1]).toEqual({
      organizationId: 'org',
      ticket: null,
    });
    expect(db.update).not.toHaveBeenCalled();
  });

  it('已保留的號碼牌到 20 分鐘才算逾時', async () => {
    const ticket = {
      calledAt,
      confirmedAt: new Date('2026-10-06T03:05:00Z'),
      organizationId: 'org',
      status: 'called',
    };

    const early = run(
      [ticket],
      new Date('2026-10-06T03:09:30Z'),
      new Date('2026-10-06T03:10:30Z'),
    );
    await early.result;
    expect(early.emit).not.toHaveBeenCalled();

    const late = run(
      [ticket],
      new Date('2026-10-06T03:19:30Z'),
      new Date('2026-10-06T03:20:30Z'),
    );
    await late.result;
    expect(late.emit).toHaveBeenCalledOnce();
  });

  it('上一輪已逾時的號碼牌不再推送', async () => {
    const { emit, result } = run(
      [
        {
          calledAt,
          confirmedAt: null,
          organizationId: 'org',
          status: 'called',
        },
      ],
      new Date('2026-10-06T03:30:00Z'),
      new Date('2026-10-06T03:31:00Z'),
    );

    await result;
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('WaitlistService.getSettingsBySlug', () => {
  it.each([
    [[1, 12], true],
    [[], false],
  ])(
    'opens the waitlist only when the store has dine-in tables (%j)',
    async (tableNumbers, enabled) => {
      const { service } = createService({ tableNumbers });

      await expect(service.getSettingsBySlug('slug')).resolves.toEqual({
        cutoffMinutes: 60,
        enabled,
        groups: [
          { maxPartySize: 2, minPartySize: 1, prefix: 'A' },
          { maxPartySize: 4, minPartySize: 3, prefix: 'B' },
          { maxPartySize: 10, minPartySize: 5, prefix: 'C' },
        ],
      });
    },
  );

  it('does not write any setting', async () => {
    const { db, service } = createService({});

    await service.getSettingsBySlug('slug');

    expect(db.transaction).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });
});
