import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import { platformDateString } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { WaitlistTicketStatus } from '../db/schema/waitlist.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { WAITLIST_UPDATED_EVENT } from '../events/waitlist-updated.event.js';
import { issueOrderQrSession } from '../orders/order-qr-token.js';
import { OrderQrService } from '../orders/order-qr.service.js';
import type { PairedTablet } from '../tablets/tablets.service.js';

import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService.seatAtTable', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: WaitlistService;
  let emitter: EventEmitter2;

  const store = {
    createdAt: new Date(),
    addressCountry: 'TW',
    addressLocality: '中正區',
    addressRegion: '臺北市',
    postalCode: '100',
    streetAddress: '忠孝西路一段 1 號',
  };

  beforeAll(async () => {
    vi.stubEnv('BETTER_AUTH_SECRET', 'test-secret');
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    emitter = new EventEmitter2();
    service = new WaitlistService(
      db as unknown as DrizzleDB,
      emitter,
      new OrderQrService(db as unknown as DrizzleDB),
    );

    await db.insert(schema.organization).values([
      { ...store, id: 'store', name: 'Biru', slug: 'biru' },
      { ...store, id: 'other', name: 'Other', slug: 'other' },
    ]);
    await client.exec(diningTablesSql('store', 4));
    await client.exec(diningTablesSql('other', 4));
    await db.insert(schema.organizationQrSecret).values([
      { organizationId: 'store', secret: 'qr-secret' },
      { organizationId: 'other', secret: 'qr-secret' },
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
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    await db.delete(schema.waitlistTicket);
  });

  let nextNumber = 1;
  const seedTicket = async (
    id: string,
    status: WaitlistTicketStatus,
    {
      calledAt = status === 'waiting' ? null : new Date(),
      endedAt = null,
      organizationId = 'store',
      phoneNumber = null,
      rejoinedAt = null,
      userId = null,
    }: {
      calledAt?: Date | null;
      endedAt?: Date | null;
      organizationId?: string;
      phoneNumber?: string | null;
      rejoinedAt?: Date | null;
      userId?: string | null;
    } = {},
  ) => {
    await db.insert(schema.waitlistTicket).values({
      id,
      organizationId,
      serviceDate: platformDateString(new Date()),
      prefix: 'A',
      number: nextNumber++,
      partySize: 2,
      locale: 'zh-TW',
      status,
      calledAt,
      endedAt,
      phoneNumber,
      rejoinedAt,
      userId,
    });
  };

  const statusOf = async (id: string) =>
    (
      await db.query.waitlistTicket.findFirst({
        where: (ticket, { eq }) => eq(ticket.id, id),
      })
    )?.status;

  const tableSession = (organizationId = 'store') =>
    issueOrderQrSession(organizationId, 'qr-secret', 'dineIn', 2).value;

  it('seats the called tickets this phone holds', async () => {
    await seedTicket('called', 'called');
    const emitted = vi.fn();
    emitter.on(WAITLIST_UPDATED_EVENT, emitted);

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      ['called'],
      null,
      null,
    );

    expect(tickets).toEqual([
      expect.objectContaining({ id: 'called', status: 'seated' }),
    ]);
    expect(await statusOf('called')).toBe('seated');
    expect(emitted).toHaveBeenCalledWith({
      organizationId: 'store',
      ticket: { id: 'called', status: 'seated' },
    });
    emitter.removeAllListeners(WAITLIST_UPDATED_EVENT);
  });

  it('seats the called tickets of the signed-in member without their ids', async () => {
    await seedTicket('mine', 'called', { userId: 'member' });

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      [],
      'member',
      null,
    );

    expect(tickets.map(({ id }) => id)).toEqual(['mine']);
  });

  it.each<WaitlistTicketStatus>(['waiting', 'cancelled', 'seated'])(
    'leaves a %s ticket as it is',
    async (status) => {
      await seedTicket('held', status);

      const { tickets } = await service.seatAtTable(
        'biru',
        tableSession(),
        ['held'],
        null,
        null,
      );

      expect(tickets).toEqual([]);
      expect(await statusOf('held')).toBe(status);
    },
  );

  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000);

  it('seats a ticket skipped within the last 30 minutes', async () => {
    await seedTicket('skipped', 'noShow', { endedAt: minutesAgo(29) });

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      ['skipped'],
      null,
      null,
    );

    expect(tickets).toEqual([
      expect.objectContaining({ id: 'skipped', status: 'seated' }),
    ]);
    expect(await statusOf('skipped')).toBe('seated');
  });

  it('leaves a ticket skipped more than 30 minutes ago as it is', async () => {
    await seedTicket('skipped', 'noShow', { endedAt: minutesAgo(31) });

    await expect(
      service.seatAtTable('biru', tableSession(), ['skipped'], null, null),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('skipped')).toBe('noShow');
  });

  it('leaves a ticket skipped again after rejoining as it is', async () => {
    await seedTicket('skipped', 'noShow', {
      endedAt: minutesAgo(5),
      rejoinedAt: minutesAgo(20),
    });

    await expect(
      service.seatAtTable('biru', tableSession(), ['skipped'], null, null),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('skipped')).toBe('noShow');
  });

  it('seats only the called ticket when an earlier one was skipped', async () => {
    await seedTicket('skipped', 'noShow', { endedAt: minutesAgo(10) });
    await seedTicket('called', 'called');

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      ['skipped', 'called'],
      null,
      null,
    );

    expect(tickets.map(({ id }) => id)).toEqual(['called']);
    expect(await statusOf('skipped')).toBe('noShow');

    await expect(
      service.seatAtTable(
        'biru',
        tableSession(),
        ['skipped', 'called'],
        null,
        null,
      ),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('skipped')).toBe('noShow');
  });

  it('leaves a later skipped ticket as it is after an earlier one was seated', async () => {
    await seedTicket('called', 'called');
    await seedTicket('skipped', 'noShow', { endedAt: minutesAgo(10) });
    const held = ['called', 'skipped'];

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      held,
      null,
      null,
    );

    expect(tickets.map(({ id }) => id)).toEqual(['called']);
    await expect(
      service.seatAtTable('biru', tableSession(), held, null, null),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('skipped')).toBe('noShow');
  });

  it('leaves a skipped ticket as it is after its guests took a new one', async () => {
    await seedTicket('skipped', 'noShow', { endedAt: minutesAgo(10) });
    await seedTicket('retaken', 'waiting');

    await expect(
      service.seatAtTable(
        'biru',
        tableSession(),
        ['skipped', 'retaken'],
        null,
        null,
      ),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('skipped')).toBe('noShow');
  });

  it('seats only the latest of the skipped tickets of the signed-in member', async () => {
    await seedTicket('earlier', 'noShow', {
      endedAt: minutesAgo(20),
      userId: 'member',
    });
    await seedTicket('later', 'noShow', {
      endedAt: minutesAgo(5),
      userId: 'member',
    });
    await seedTicket('stranger', 'noShow', { endedAt: minutesAgo(1) });

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      [],
      'member',
      null,
    );

    expect(tickets.map(({ id }) => id)).toEqual(['later']);
    expect(await statusOf('earlier')).toBe('noShow');
    expect(await statusOf('stranger')).toBe('noShow');

    await expect(
      service.seatAtTable('biru', tableSession(), [], 'member', null),
    ).resolves.toEqual({ tickets: [] });
  });

  it('leaves tickets of another store and of other members alone', async () => {
    await seedTicket('elsewhere', 'called', { organizationId: 'other' });
    await seedTicket('stranger', 'called');

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      ['elsewhere'],
      'member',
      null,
    );

    expect(tickets).toEqual([]);
    expect(await statusOf('elsewhere')).toBe('called');
    expect(await statusOf('stranger')).toBe('called');
  });

  it('seats nothing for a guest who holds no tickets', async () => {
    await seedTicket('stranger', 'called');

    await expect(
      service.seatAtTable('biru', tableSession(), [], null, null),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('stranger')).toBe('called');
  });

  it('seats nothing without a table qr session of this store', async () => {
    await seedTicket('called', 'called');

    await expect(
      service.seatAtTable(
        'biru',
        tableSession('other'),
        ['called'],
        null,
        null,
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.seatAtTable(
        'biru',
        issueOrderQrSession('store', 'qr-secret', 'counter', null).value,
        ['called'],
        null,
        null,
      ),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('called')).toBe('called');
  });

  describe('on an order tablet', () => {
    const orderTablet = {
      organizationId: 'store',
      purpose: 'order',
    } as PairedTablet;

    const otherTablets: [string, PairedTablet][] = [
      ['a waitlist tablet', { ...orderTablet, purpose: 'waitlist' }],
      [
        'an order tablet of another store',
        { ...orderTablet, organizationId: 'other' },
      ],
    ];

    it('lists the called tickets of this store, the latest call first', async () => {
      await seedTicket('guest', 'called', {
        calledAt: minutesAgo(5),
        phoneNumber: '+886912345678',
      });
      await seedTicket('member', 'called', {
        calledAt: minutesAgo(1),
        phoneNumber: '+886987654321',
        userId: 'member',
      });
      await seedTicket('waiting', 'waiting');
      await seedTicket('skipped', 'noShow', { endedAt: minutesAgo(1) });
      await seedTicket('elsewhere', 'called', { organizationId: 'other' });

      const tickets = await service.listCalledTickets('biru', orderTablet);

      expect(tickets).toEqual([
        {
          createdAt: expect.any(Date) as Date,
          id: 'member',
          member: { image: null, name: 'G*t' },
          partySize: 2,
          phoneSuffix: '321',
          ticketNumber: expect.stringMatching(/^A\d{3}$/) as string,
        },
        {
          createdAt: expect.any(Date) as Date,
          id: 'guest',
          member: null,
          partySize: 2,
          phoneSuffix: '678',
          ticketNumber: expect.stringMatching(/^A\d{3}$/) as string,
        },
      ]);
    });

    it('seats the picked ticket without a table qr session', async () => {
      await seedTicket('picked', 'called');
      await seedTicket('another', 'called');
      const pick = () =>
        service.seatAtTable('biru', undefined, ['picked'], null, orderTablet);

      expect((await pick()).tickets).toEqual([
        expect.objectContaining({ id: 'picked', status: 'seated' }),
      ]);
      expect(await statusOf('another')).toBe('called');
      await expect(pick()).resolves.toEqual({ tickets: [] });
    });

    it.each(otherTablets)('refuses %s', async (_, tablet) => {
      await seedTicket('called', 'called');

      await expect(
        service.listCalledTickets('biru', tablet),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        service.seatAtTable('biru', tableSession(), ['called'], null, tablet),
      ).rejects.toMatchObject({ status: 403 });
      expect(await statusOf('called')).toBe('called');
    });
  });
});
