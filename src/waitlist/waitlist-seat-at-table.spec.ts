import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { platformDateString } from '../common/constants/timezone.js';
import * as schema from '../db/schema/index.js';
import type { WaitlistTicketStatus } from '../db/schema/waitlist.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { WAITLIST_UPDATED_EVENT } from '../events/waitlist-updated.event.js';
import { issueOrderQrSession } from '../orders/order-qr-token.js';
import { OrderQrService } from '../orders/order-qr.service.js';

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
    dineInTableCount: 4,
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
      organizationId = 'store',
      userId = null,
    }: { organizationId?: string; userId?: string | null } = {},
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
      calledAt: status === 'waiting' ? null : new Date(),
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
    );

    expect(tickets.map(({ id }) => id)).toEqual(['mine']);
  });

  it.each<WaitlistTicketStatus>(['waiting', 'noShow', 'cancelled', 'seated'])(
    'leaves a %s ticket as it is',
    async (status) => {
      await seedTicket('held', status);

      const { tickets } = await service.seatAtTable(
        'biru',
        tableSession(),
        ['held'],
        null,
      );

      expect(tickets).toEqual([]);
      expect(await statusOf('held')).toBe(status);
    },
  );

  it('leaves tickets of another store and of other members alone', async () => {
    await seedTicket('elsewhere', 'called', { organizationId: 'other' });
    await seedTicket('stranger', 'called');

    const { tickets } = await service.seatAtTable(
      'biru',
      tableSession(),
      ['elsewhere'],
      'member',
    );

    expect(tickets).toEqual([]);
    expect(await statusOf('elsewhere')).toBe('called');
    expect(await statusOf('stranger')).toBe('called');
  });

  it('seats nothing for a guest who holds no tickets', async () => {
    await seedTicket('stranger', 'called');

    await expect(
      service.seatAtTable('biru', tableSession(), [], null),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('stranger')).toBe('called');
  });

  it('seats nothing without a table qr session of this store', async () => {
    await seedTicket('called', 'called');

    await expect(
      service.seatAtTable('biru', tableSession('other'), ['called'], null),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.seatAtTable(
        'biru',
        issueOrderQrSession('store', 'qr-secret', 'counter', null).value,
        ['called'],
        null,
      ),
    ).resolves.toEqual({ tickets: [] });
    expect(await statusOf('called')).toBe('called');
  });
});
