import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import { platformDateString } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { WaitlistTicket } from '../db/schema/waitlist.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { WAITLIST_UPDATED_EVENT } from '../events/waitlist-updated.event.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import {
  issueWaitlistQrSession,
  verifyWaitlistQrSession,
} from './waitlist-qr-token.js';
import { WaitlistService } from './waitlist.service.js';

const NOW = new Date('2026-10-06T04:00:00Z');
const QR_SECRET = 'qr-secret';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const orderTablet = {
  organizationId: 'store',
  purpose: 'order',
} as PairedTablet;

describe('WaitlistService rejoining after a no-show', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: WaitlistService;
  let emitter: EventEmitter2;

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    emitter = new EventEmitter2();
    service = new WaitlistService(
      db as unknown as DrizzleDB,
      emitter,
      new OrderQrService(db as unknown as DrizzleDB),
    );

    const store = {
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '中正區',
      addressRegion: '臺北市',
      postalCode: '100',
      streetAddress: '忠孝西路一段 1 號',
    };
    await db.insert(schema.organization).values([
      { ...store, id: 'store', name: 'Biru', slug: 'biru' },
      { ...store, id: 'other', name: 'Other', slug: 'other' },
    ]);
    await client.exec(diningTablesSql('store', 4));
    await client.exec(diningTablesSql('other', 4));
    await db.insert(schema.organizationQrSecret).values([
      { organizationId: 'store', secret: QR_SECRET },
      { organizationId: 'other', secret: QR_SECRET },
    ]);
    await db.insert(schema.user).values({
      id: 'member',
      name: 'Guest',
      email: 'guest@example.com',
      emailVerified: true,
      firstName: 'Guest',
      role: 'user',
    });
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    vi.setSystemTime(NOW);
    await db.delete(schema.waitlistTicket);
  });

  const seed = async (
    id: string,
    number: number,
    values: Partial<typeof schema.waitlistTicket.$inferInsert> = {},
  ) => {
    await db.insert(schema.waitlistTicket).values({
      id,
      organizationId: 'store',
      serviceDate: platformDateString(new Date()),
      prefix: 'A',
      number,
      partySize: 2,
      phoneNumber: `+88691200000${number}`,
      locale: 'zh-TW',
      createdAt: minutesAgo(60 - number),
      ...values,
    });
  };

  const skipped = (minutes = 10): Partial<WaitlistTicket> => ({
    calledAt: minutesAgo(minutes + 15),
    confirmedAt: minutesAgo(minutes + 14),
    endedAt: minutesAgo(minutes),
    status: 'noShow',
  });

  const find = (id: string) =>
    db.query.waitlistTicket.findFirst({
      where: eq(schema.waitlistTicket.id, id),
    });

  const scan = () => issueWaitlistQrSession('store', QR_SECRET).value;

  const rejoin = (ticketIds: string[], userId: string | null = null) =>
    service.rejoinQueue('biru', ticketIds, userId, scan(), null);

  const queue = async () =>
    (await service.listAdmin('biru')).tickets
      .filter(({ status }) => status === 'waiting')
      .map(({ aheadCount, id }) => [id, aheadCount]);

  it('queues the ticket behind the next two waiting parties of its group', async () => {
    await seed('skipped', 1, skipped());
    for (const [index, id] of ['w2', 'w3', 'w4'].entries())
      await seed(id, index + 2);
    await seed('b1', 1, {
      partySize: 4,
      phoneNumber: '+886912000099',
      prefix: 'B',
    });
    const emitted = vi.fn();
    emitter.on(WAITLIST_UPDATED_EVENT, emitted);

    const { ticket } = await rejoin(['skipped']);

    expect(ticket).toMatchObject({
      aheadCount: 2,
      calledAt: null,
      confirmedAt: null,
      endedAt: null,
      id: 'skipped',
      status: 'waiting',
      ticketNumber: 'A001',
    });
    expect(await queue()).toEqual(
      expect.arrayContaining([
        ['w2', 0],
        ['w3', 1],
        ['skipped', 2],
        ['w4', 3],
        ['b1', 0],
      ]),
    );
    expect(await service.getTicket('biru', 'w4')).toMatchObject({
      aheadCount: 3,
    });
    // 帶上號碼牌會被通知服務當成新取號而重寄信
    expect(emitted).toHaveBeenCalledExactlyOnceWith({
      organizationId: 'store',
      ticket: null,
    });
    emitter.removeAllListeners(WAITLIST_UPDATED_EVENT);
  });

  it('keeps parties that rejoin one after another in that order', async () => {
    await seed('first', 1, skipped());
    await seed('second', 2, skipped());
    for (const [index, id] of ['w3', 'w4', 'w5'].entries())
      await seed(id, index + 3);

    await rejoin(['first']);
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    await rejoin(['second']);

    expect(await queue()).toEqual([
      ['w3', 0],
      ['w4', 1],
      ['first', 2],
      ['second', 3],
      ['w5', 4],
    ]);

    for (const id of ['w3', 'w4'])
      await service.transitionTicket('biru', id, 'called');
    await seed('third', 6, skipped(1));
    vi.setSystemTime(new Date(NOW.getTime() + 2000));
    await rejoin(['third']);

    expect((await queue()).map(([id]) => id)).toEqual([
      'first',
      'second',
      'third',
      'w5',
    ]);
  });

  it.each([0, 1])(
    'queues the ticket last with %i parties waiting, ahead of anyone who joins later',
    async (waiting) => {
      await seed('skipped', 1, skipped());
      if (waiting) await seed('w2', 2);

      const { ticket } = await rejoin(['skipped']);
      expect(ticket?.aheadCount).toBe(waiting);

      vi.setSystemTime(new Date(NOW.getTime() + 1000));
      await seed('later', 3, { createdAt: new Date() });
      expect((await queue()).at(-1)).toEqual(['later', waiting + 1]);
    },
  );

  it('lets a ticket rejoin only once', async () => {
    await seed('skipped', 1, skipped());
    await rejoin(['skipped']);
    await service.transitionTicket('biru', 'skipped', 'called');
    await service.transitionTicket('biru', 'skipped', 'noShow');

    await expect(rejoin(['skipped'])).resolves.toEqual({ ticket: null });
    expect(await service.getTicket('biru', 'skipped')).toMatchObject({
      rejoinUntil: null,
      status: 'noShow',
    });
  });

  it('tells until when a skipped ticket can rejoin', async () => {
    await seed('skipped', 1, skipped(10));

    expect(await service.getTicket('biru', 'skipped')).toMatchObject({
      rejoinUntil: new Date(NOW.getTime() + 20 * 60_000),
    });
  });

  it('leaves a ticket skipped more than 30 minutes ago as it is', async () => {
    await seed('skipped', 1, skipped(31));

    await expect(rejoin(['skipped'])).resolves.toEqual({ ticket: null });
    expect(await find('skipped')).toMatchObject({ status: 'noShow' });
  });

  it('needs a QR code scanned after the ticket was skipped', async () => {
    await seed('skipped', 1, skipped(10));
    vi.setSystemTime(minutesAgo(11));
    const scannedBefore = scan();
    vi.setSystemTime(NOW);
    const renewed = await service.renewQrSession('biru', scannedBefore);

    expect(renewed?.session.expiresAt.getTime()).toBeGreaterThan(
      Number(
        verifyWaitlistQrSession(
          'store',
          QR_SECRET,
          scannedBefore,
        )?.expiresAt.getTime(),
      ),
    );
    for (const session of [undefined, scannedBefore, renewed?.value])
      await expect(
        service.rejoinQueue('biru', ['skipped'], null, session, null),
      ).resolves.toEqual({ ticket: null });

    expect((await rejoin(['skipped'])).ticket?.id).toBe('skipped');
  });

  it('finds the ticket of the signed-in member without its id', async () => {
    await seed('mine', 1, { ...skipped(), userId: 'member' });
    await seed('stranger', 2, skipped(1));

    expect((await rejoin([], 'member')).ticket?.id).toBe('mine');
    expect(await find('stranger')).toMatchObject({ status: 'noShow' });
  });

  it('leaves the skipped ticket as it is after its guests took a new one', async () => {
    await seed('skipped', 1, skipped());
    await seed('retaken', 2);

    await expect(rejoin(['skipped', 'retaken'])).resolves.toEqual({
      ticket: null,
    });
  });

  it('rejects a phone number that is already queued with another ticket', async () => {
    await seed('skipped', 1, { ...skipped(), phoneNumber: '+886912345678' });
    await seed('retaken', 2, { phoneNumber: '+886912345678' });

    await expect(rejoin(['skipped'])).rejects.toMatchObject({
      response: { code: 'waitlistPhoneInQueue' },
    });
  });

  it('lists the tickets that can still rejoin on a store tablet, which needs no scan', async () => {
    await seed('earlier', 1, skipped(20));
    await seed('later', 2, skipped(5));
    await seed('late', 3, skipped(31));
    await seed('used', 4, { ...skipped(), rejoinedAt: minutesAgo(20) });
    await seed('waiting', 5);
    await seed('elsewhere', 6, { ...skipped(), organizationId: 'other' });

    expect(await service.listNoShowTickets('biru', orderTablet)).toEqual([
      {
        createdAt: minutesAgo(58),
        id: 'later',
        partySize: 2,
        phoneSuffix: '002',
        ticketNumber: 'A002',
      },
      {
        createdAt: minutesAgo(59),
        id: 'earlier',
        partySize: 2,
        phoneSuffix: '001',
        ticketNumber: 'A001',
      },
    ]);

    const { ticket } = await service.rejoinQueue(
      'biru',
      ['earlier'],
      null,
      undefined,
      orderTablet,
    );
    expect(ticket).toMatchObject({ aheadCount: 1, id: 'earlier' });
  });

  it('rejects another store’s tablet', async () => {
    const tablet: PairedTablet = { ...orderTablet, organizationId: 'other' };
    await seed('skipped', 1, skipped());

    await expect(
      service.listNoShowTickets('biru', tablet),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.rejoinQueue('biru', ['skipped'], null, scan(), tablet),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('starts over when the party size moves a rejoined ticket to another group', async () => {
    await seed('skipped', 1, skipped());
    await rejoin(['skipped']);
    await seed('b1', 1, {
      partySize: 4,
      phoneNumber: '+886912000099',
      prefix: 'B',
    });

    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    await service.updateTicket('biru', 'skipped', {
      name: 'Guest',
      partySize: 3,
      phoneNumber: '+886912000001',
    });

    expect(await find('skipped')).toMatchObject({
      prefix: 'B',
      queuedAfter: null,
      rejoinedAt: null,
    });
    expect(await queue()).toEqual([
      ['b1', 0],
      ['skipped', 1],
    ]);
  });
});
