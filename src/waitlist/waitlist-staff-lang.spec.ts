import { PGlite } from '@electric-sql/pglite';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { OrderQrService } from '../orders/order-qr.service.js';

import type { PairedTablet } from '../tablets/tablets.service.js';

import { WaitlistService } from './waitlist.service.js';

describe('WaitlistService staff ticket language', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: WaitlistService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new WaitlistService(
      db as unknown as DrizzleDB,
      new EventEmitter2(),
      {} as OrderQrService,
    );

    await db.insert(schema.organization).values({
      id: 'store',
      name: 'Biru',
      slug: 'biru',
      createdAt: new Date(),
      addressCountry: 'TW',
      addressLocality: '中正區',
      addressRegion: '臺北市',
      postalCode: '100',
      streetAddress: '忠孝西路一段 1 號',
    });
    await client.exec(diningTablesSql('store', 4));
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await db.delete(schema.waitlistTicket);
    await db.delete(schema.user);
  });

  const dto = {
    email: 'guest@example.com',
    name: '王小明',
    partySize: 2,
    phoneNumber: '+886912345678',
  };

  const takeTicket = () =>
    service.createTicket('biru', dto, null, 'ja', null, undefined, {
      organizationId: 'store',
      purpose: 'waitlist',
    } as PairedTablet);

  const storedLocale = async (id: string) =>
    (
      await db.query.waitlistTicket.findFirst({
        columns: { locale: true },
        where: (row, { eq }) => eq(row.id, id),
      })
    )?.locale;

  it('changes the notification language when the staff picks one', async () => {
    const ticket = await takeTicket();

    await service.updateTicket('biru', ticket.id, { ...dto, lang: 'en' });

    expect(await storedLocale(ticket.id)).toBe('en');
  });

  it('keeps the notification language when the staff leaves it out', async () => {
    const ticket = await takeTicket();

    await service.updateTicket('biru', ticket.id, { ...dto, name: '王大明' });

    expect(await storedLocale(ticket.id)).toBe('ja');
  });

  it('returns the notification language on the admin board and list', async () => {
    const ticket = await takeTicket();

    expect(
      (await service.listAdmin('biru')).tickets.find(
        ({ id }) => id === ticket.id,
      )?.lang,
    ).toBe('ja');
    expect(
      (await service.listTickets('biru')).data.find(
        ({ id }) => id === ticket.id,
      )?.lang,
    ).toBe('ja');
  });

  it('returns a verified member’s account language since their emails use it', async () => {
    const ticket = await takeTicket();
    await db.insert(schema.user).values({
      id: 'member',
      name: 'Guest',
      email: 'guest@example.com',
      emailVerified: true,
      firstName: 'Guest',
      lang: 'ko',
      role: 'user',
    });

    expect(
      (await service.listAdmin('biru')).tickets.find(
        ({ id }) => id === ticket.id,
      )?.lang,
    ).toBe('ko');
    expect(
      (await service.listTickets('biru')).data.find(
        ({ id }) => id === ticket.id,
      )?.lang,
    ).toBe('ko');
  });

  it('keeps the ticket language while the member has not verified the email', async () => {
    const ticket = await takeTicket();
    await db.insert(schema.user).values({
      id: 'member',
      name: 'Guest',
      email: 'guest@example.com',
      firstName: 'Guest',
      lang: 'ko',
      role: 'user',
    });

    expect(
      (await service.listAdmin('biru')).tickets.find(
        ({ id }) => id === ticket.id,
      )?.lang,
    ).toBe('ja');
  });
});
