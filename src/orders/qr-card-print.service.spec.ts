import { join } from 'node:path';

import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nModule, I18nService } from 'nestjs-i18n';
import QRCode from 'qrcode';

import { diningTablesSql } from '../../test/dining-tables.js';
import { createPGlite } from '../../test/pglite.js';

import * as schema from '../db/schema/index.js';
import { printer as printerTable } from '../db/schema/printers.js';
import { qrCardPrintJob } from '../db/schema/qr-card-prints.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  PRINTER_OFFLINE_AFTER_MS,
  PrintersService,
} from '../printers/printers.service.js';
import { waitlistQrToken } from '../waitlist/waitlist-qr-token.js';

import { dineInTableToken, orderModeToken } from './order-qr-token.js';
import {
  QR_CARD_PRINT_EXPIRES_MS,
  QrCardPrintService,
} from './qr-card-print.service.js';
import { QrCardsService } from './qr-cards.service.js';

const NEXT_URL = 'https://biru.test';
const SECRET = 'qr-secret';

const response = (id: string, success: boolean, code = '') =>
  `<PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>${id}</printjobid></Parameter><PrintResponse><response success="${success}" code="${code}"/></PrintResponse></ePOSPrint></PrintResponseInfo>`;

describe('QrCardPrintService（PGlite）', () => {
  const ORG = 'org-1';

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let moduleRef: TestingModule;
  let printers: PrintersService;
  let service: QrCardPrintService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
      ],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await client.close();
  });

  beforeEach(async () => {
    const config = { getOrThrow: () => NEXT_URL } as unknown as ConfigService;

    await client.exec('truncate printer, organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address, drive_thru_enabled) values ($1, '碧露咖啡', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段', true)`,
      [ORG],
    );
    await client.exec(diningTablesSql(ORG, 7));
    await client.query(
      `insert into organization_qr_secret (organization_id, secret) values ($1, $2)
       on conflict (organization_id) do update set secret = excluded.secret`,
      [ORG, SECRET],
    );
    printers = new PrintersService(db as unknown as DrizzleDB, config);
    service = new QrCardPrintService(
      db as unknown as DrizzleDB,
      printers,
      new QrCardsService(
        db as unknown as DrizzleDB,
        moduleRef.get<I18nService<I18nTranslations>>(I18nService),
        config,
      ),
    );
  });

  afterEach(() => vi.restoreAllMocks());

  const addPrinter = async (lastSeenAt: Date | null = new Date()) => {
    const [created] = await db
      .insert(printerTable)
      .values({
        digestHa1: 'x',
        id: 'printer-1',
        lastSeenAt,
        organizationId: ORG,
        purpose: 'invoice',
        username: 'biru-invoice',
      })
      .returning();

    return created;
  };

  const jobs = () =>
    db
      .select({
        card: qrCardPrintJob.card,
        lang: qrCardPrintJob.lang,
        status: qrCardPrintJob.status,
        tableNumber: qrCardPrintJob.tableNumber,
      })
      .from(qrCardPrintJob)
      .orderBy(asc(qrCardPrintJob.createdAt));

  const urlsOf = async (poll: () => Promise<unknown>) => {
    const create = vi.spyOn(QRCode, 'create').mockClear();
    await poll();

    return create.mock.calls.map(([text]) => text);
  };

  const tableUrl = (tableNumber: number) =>
    `${NEXT_URL}/order/dine-in/biru?${new URLSearchParams({
      tableNumber: String(tableNumber),
      tableToken: dineInTableToken(ORG, SECRET, tableNumber),
    })}`;

  it('印全部桌號時一桌一張、照桌號順序，分批送出', async () => {
    const printer = await addPrinter();

    await service.enqueueDineInTables(ORG, undefined, 'zh-TW');

    expect(await urlsOf(() => service.poll(printer))).toEqual(
      [1, 2, 3, 4, 5].map(tableUrl),
    );
    expect(await urlsOf(() => service.poll(printer))).toEqual(
      [6, 7].map(tableUrl),
    );
    expect(await service.poll(printer)).toEqual([]);
  });

  it('外帶、貓速通與候位各印一張，網址和後台顯示的 QR code 相同', async () => {
    const printer = await addPrinter();

    await service.enqueueOrderMode(ORG, 'counter', 'zh-TW');
    await service.enqueueOrderMode(ORG, 'driveThru', 'zh-TW');
    await service.enqueueWaitlist(ORG, 'zh-TW');

    expect(new Set(await urlsOf(() => service.poll(printer)))).toEqual(
      new Set([
        `${NEXT_URL}/order/counter/biru?${new URLSearchParams({ modeToken: orderModeToken(ORG, SECRET, 'counter') })}`,
        `${NEXT_URL}/order/drive-thru/biru?${new URLSearchParams({ modeToken: orderModeToken(ORG, SECRET, 'driveThru') })}`,
        `${NEXT_URL}/api/organizations/biru/waitlist/qr?${new URLSearchParams({ token: waitlistQrToken(ORG, SECRET) })}`,
      ]),
    );
  });

  it('連按只印一份，換語系再按會另外印，印完後可以再印', async () => {
    const printer = await addPrinter();

    await service.enqueueDineInTables(ORG, 2, 'zh-TW');
    await service.enqueueDineInTables(ORG, undefined, 'zh-TW');
    await service.enqueueOrderMode(ORG, 'counter', 'zh-TW');
    await service.enqueueOrderMode(ORG, 'counter', 'zh-TW');
    await service.enqueueOrderMode(ORG, 'counter', 'en');
    expect(await jobs()).toHaveLength(7 + 2);

    await db.delete(qrCardPrintJob);
    await service.enqueueDineInTables(ORG, 2, 'zh-TW');
    const [entry] = await service.poll(printer);
    expect(entry.id).toMatch(/^[0-9a-f]{1,30}$/);
    await printers.report(printer, response(entry.id, true));
    await service.enqueueDineInTables(ORG, 2, 'zh-TW');

    expect((await jobs()).map(({ status }) => status)).toEqual([
      'printed',
      'queued',
    ]);
  });

  it('還沒開始印的失敗退回佇列，可能印出一部分的不重印', async () => {
    const printer = await addPrinter();
    await service.enqueueWaitlist(ORG, 'zh-TW');

    const [first] = await service.poll(printer);
    await printers.report(printer, response(first.id, false, 'EX_SPOOLER'));
    const [second] = await service.poll(printer);
    expect(second.id).toBe(first.id);

    await printers.report(
      printer,
      response(second.id, false, 'EPTR_REC_EMPTY'),
    );
    expect(await service.poll(printer)).toEqual([]);
    expect(await jobs()).toEqual([
      expect.objectContaining({ status: 'unknown' }),
    ]);
  });

  it('印表機斷線太久的不再印，不會隔天突然吐出一疊', async () => {
    const printer = await addPrinter();
    await service.enqueueWaitlist(ORG, 'zh-TW');
    await db.update(qrCardPrintJob).set({
      createdAt: new Date(Date.now() - QR_CARD_PRINT_EXPIRES_MS - 1000),
    });

    expect(await service.poll(printer)).toEqual([]);
    expect(await jobs()).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ]);
  });

  it('排隊期間刪掉的桌號取消，其餘照印', async () => {
    const printer = await addPrinter();
    vi.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
    await service.enqueueDineInTables(ORG, undefined, 'zh-TW');
    await client.query('delete from dining_table where table_number > 2');

    expect(await service.poll(printer)).toHaveLength(2);
    expect((await jobs()).map(({ status }) => status).slice(0, 5)).toEqual([
      'sent',
      'sent',
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
  });

  it('桌號不存在、沒有印表機或印表機離線時拒絕，不排進佇列', async () => {
    await expect(
      service.enqueueDineInTables(ORG, 8, 'zh-TW'),
    ).rejects.toMatchObject({ response: { code: 'tableNumberOutOfRange' } });
    await expect(service.enqueueWaitlist(ORG, 'zh-TW')).rejects.toMatchObject({
      response: { code: 'invoicePrinterNotConfigured' },
    });

    await addPrinter(new Date(Date.now() - PRINTER_OFFLINE_AFTER_MS - 1000));
    await expect(service.enqueueWaitlist(ORG, 'zh-TW')).rejects.toMatchObject({
      response: { code: 'invoicePrinterOffline' },
    });
    expect(await jobs()).toEqual([]);
  });

  it('印不出來的字當場回報，不留在佇列', async () => {
    await addPrinter();
    await client.query(
      `insert into organization_wifi (organization_id, ssid, password) values ($1, '😀', '')`,
      [ORG],
    );

    await expect(
      service.enqueueDineInTables(ORG, 1, 'zh-TW'),
    ).rejects.toMatchObject({
      response: { code: 'qrCardPdfUnsupportedCharacter' },
    });
    expect(await jobs()).toEqual([]);
  });
});
