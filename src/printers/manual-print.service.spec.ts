import type { PGlite } from '@electric-sql/pglite';
import type { ConfigService } from '@nestjs/config';
import { asc } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';

import * as schema from '../db/schema/index.js';
import { manualPrintJob } from '../db/schema/manual-prints.js';
import { printer as printerTable } from '../db/schema/printers.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  MANUAL_PRINT_EXPIRES_MS,
  ManualPrintService,
} from './manual-print.service.js';
import {
  PRINTER_OFFLINE_AFTER_MS,
  type PrintJobSource,
  PrintersService,
} from './printers.service.js';
import type { PrintResult } from './server-direct-print.js';

const response = (id: string, success: boolean, code = '') =>
  `<PrintResponseInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><printjobid>${id}</printjobid></Parameter><PrintResponse><response success="${success}" code="${code}"/></PrintResponse></ePOSPrint></PrintResponseInfo>`;

describe('ManualPrintService（PGlite）', () => {
  const ORG = 'org-1';
  const USER = 'user-1';

  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let printers: PrintersService;
  let service: ManualPrintService;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate printer, organization, "user" cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, '碧露咖啡', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await client.query(
      `insert into "user" (id, name, first_name, last_name, email) values ($1, '店員', '員', '店', 'staff@example.com')`,
      [USER],
    );
    printers = new PrintersService(
      db as unknown as DrizzleDB,
      { getOrThrow: () => 'http://api.test' } as unknown as ConfigService,
    );
    service = new ManualPrintService(db as unknown as DrizzleDB, printers);
  });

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

  const enqueue = (text = '備料：洋蔥 3 顆', copies = 1) =>
    service.enqueue(ORG, { copies, text }, USER);

  const jobs = () =>
    db.select().from(manualPrintJob).orderBy(asc(manualPrintJob.createdAt));

  it('印出跳脫過的多行文字，每一份各自裁切', async () => {
    const printer = await addPrinter();

    const { id } = await enqueue('蛋 < 3 顆\r\n\r\nA & B', 2);
    const [entry] = await service.poll(printer);

    const slip =
      '<text>蛋 &lt; 3 顆&#10;</text><text>&#10;</text><text>A &amp; B&#10;</text><cut type="feed"/>';
    expect(entry).toEqual({
      id,
      receipt: `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><text lang="mul" smooth="true"/>${slip}${slip}</epos-print>`,
    });
    expect(await jobs()).toEqual([
      expect.objectContaining({ copies: 2, createdBy: USER, status: 'sent' }),
    ]);
  });

  it('別家店的印表機拿不到這家店的工作，回報也不會動到', async () => {
    const printer = await addPrinter();
    const other = { ...printer, id: 'printer-2', organizationId: 'org-2' };
    const { id } = await enqueue();

    expect(await service.poll(other)).toEqual([]);
    await service.poll(printer);
    await service.report(other, [{ code: '', printJobId: id, success: true }]);

    expect(await jobs()).toEqual([
      expect.objectContaining({ id, status: 'sent' }),
    ]);
  });

  it('沒有印表機或印表機離線時拒絕，不排進佇列', async () => {
    await expect(enqueue()).rejects.toMatchObject({
      response: { code: 'invoicePrinterNotConfigured' },
    });

    await addPrinter(new Date(Date.now() - PRINTER_OFFLINE_AFTER_MS - 1000));
    await expect(enqueue()).rejects.toMatchObject({
      response: { code: 'invoicePrinterOffline' },
    });
    expect(await jobs()).toEqual([]);
  });

  it('排隊太久沒印的取消', async () => {
    const printer = await addPrinter();
    await enqueue();
    await db.update(manualPrintJob).set({
      createdAt: new Date(Date.now() - MANUAL_PRINT_EXPIRES_MS - 1000),
    });

    expect(await service.poll(printer)).toEqual([]);
    expect(await jobs()).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ]);
  });

  it('和發票共用印表機：同一批先印發票，各自記下自己的結果', async () => {
    const printer = await addPrinter();
    const invoices: PrintJobSource = {
      poll: vi.fn(async () => [{ id: 'invoice-1', receipt: '<invoice/>' }]),
      report: vi.fn(async (_printer, results: PrintResult[]) =>
        results.filter(({ printJobId }) => printJobId !== 'invoice-1'),
      ),
    };
    printers.registerSource('invoice', invoices);
    service.onApplicationBootstrap();
    const { id } = await enqueue();

    const request = await printers.poll(printer);
    expect(request.indexOf('invoice-1')).toBeGreaterThan(-1);
    expect(request.indexOf(id)).toBeGreaterThan(request.indexOf('invoice-1'));

    await printers.report(printer, response(id, true));
    expect(await jobs()).toEqual([
      expect.objectContaining({ status: 'printed' }),
    ]);
  });
});
