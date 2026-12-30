import { join } from 'node:path';

import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { I18nModule } from 'nestjs-i18n';
import request from 'supertest';

import { createPGlite } from '../../test/pglite.js';

import * as schema from '../db/schema/index.js';
import { orderLabelJob } from '../db/schema/order-labels.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { PrinterCredentialsDto } from '../printers/dto/printer.dto.js';
import { PrintersService } from '../printers/printers.service.js';

import { CloudPrntController } from './cloud-prnt.controller.js';
import {
  LABEL_RESULT_TIMEOUT_MS,
  LabelPrinterService,
} from './label-printer.service.js';
import { OrderLabelsService } from './order-labels.service.js';

const URL = '/printers/cloudprnt';
const MAC = '00:11:e5:06:04:ff';

// https://star-m.jp/products/s_print/sdk/StarCloudPRNT/manual/en/protocol-reference/http-method-reference/index.html
class SimulatedPrinter {
  constructor(
    private readonly app: INestApplication,
    private readonly credentials: { password: string; username: string },
  ) {}

  private send(method: 'delete' | 'get' | 'post', query = {}) {
    return request(this.app.getHttpServer())
      [method](URL)
      .query(query)
      .auth(this.credentials.username, this.credentials.password);
  }

  async poll(
    statusCode = '200%20OK',
    state: { jobToken?: string; printingInProgress?: boolean } = {},
  ): Promise<string | null> {
    const { body } = await this.send('post')
      .send({
        clientAction: null,
        printerMAC: MAC,
        status: '23 6 0 0 0 0 0 0 0 ',
        statusCode,
        ...state,
      })
      .expect(200);
    const { jobReady, jobToken, mediaTypes } = body as {
      jobReady: boolean;
      jobToken?: string;
      mediaTypes?: string[];
    };
    if (jobReady) expect(mediaTypes).toEqual(['image/png']);

    return jobReady ? jobToken! : null;
  }

  fetch(token: string, type = 'image/png') {
    return this.send('get', { mac: MAC, token, type });
  }

  confirm(token: string, code = 'OK') {
    return this.send('delete', { code, mac: MAC, token }).expect(200);
  }
}

describe('CloudPRNT 模擬標籤機（PGlite）', () => {
  const ORG = 'org-1';

  let app: INestApplication;
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: LabelPrinterService;
  let credentials: PrinterCredentialsDto;
  let printer: SimulatedPrinter;

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    const moduleRef = await Test.createTestingModule({
      controllers: [CloudPrntController],
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
      ],
      providers: [
        LabelPrinterService,
        OrderLabelsService,
        PrintersService,
        { provide: DRIZZLE, useValue: db as unknown as DrizzleDB },
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'https://api.test' },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    service = moduleRef.get(LabelPrinterService);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate printer, "order", organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address)
       values ($1, '碧露咖啡', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    credentials = await service.register(ORG);
    printer = new SimulatedPrinter(app, credentials);
  });

  const addOrder = async (quantity = 1) => {
    await client.query(
      `insert into "order" (id, customer, mode, order_number, payment_method, seller_id, subtotal, order_status, fired_at)
       values ('o1', '{"name":"王小明"}', 'pickup', 'A012', 'Cash', $1, 320, 'OrderProcessing', now())`,
      [ORG],
    );
    await client.query(
      `insert into order_item (id, order_id, menu_item_id, menu_item_name, unit_price, order_quantity)
       values ('i1', 'o1', 'm1', '拿鐵', 160, $1)`,
      [quantity],
    );
  };

  const jobs = () =>
    db
      .select({
        errorCode: orderLabelJob.errorCode,
        status: orderLabelJob.status,
      })
      .from(orderLabelJob);

  const statuses = async () =>
    (await jobs()).map(({ status }) => status).toSorted();

  it('一張一張取單、拿圖、回報印好', async () => {
    await addOrder(2);

    const first = (await printer.poll())!;
    const { body, headers } = await printer.fetch(first).expect(200);
    expect(headers['content-type']).toBe('image/png');
    expect(headers['x-star-cut']).toBe('none; feed=true');
    expect((body as Buffer).subarray(1, 4).toString()).toBe('PNG');
    expect(
      await printer.poll('200%20OK', {
        jobToken: first,
        printingInProgress: true,
      }),
    ).toBeNull();
    await printer.confirm(first);

    const second = (await printer.poll())!;
    expect(second).not.toBe(first);
    await printer.fetch(second).expect(200);
    await printer.confirm(second, '200 OK');

    expect(await printer.poll()).toBeNull();
    expect(await statuses()).toEqual(['printed', 'printed']);
  });

  it('印到一半缺紙，換好紙後重印同一張', async () => {
    await addOrder();
    const token = (await printer.poll())!;
    await printer.fetch(token).expect(200);

    expect(
      await printer.poll('410%20Out%20of%20paper', { jobToken: token }),
    ).toBeNull();
    expect(await service.getStatus(ORG)).toMatchObject({
      configured: true,
      online: true,
      problem: 'paperOut',
    });

    expect(await printer.poll('200%20OK', { jobToken: token })).toBe(token);
    await printer.fetch(token).expect(200);
    await printer.confirm(token);
    expect(await jobs()).toEqual([{ errorCode: null, status: 'printed' }]);
    expect((await service.getStatus(ORG)).problem).toBeNull();
  });

  it('缺紙時不給新的工作', async () => {
    await addOrder();

    expect(await printer.poll('410%20Out%20of%20paper')).toBeNull();
    expect(await jobs()).toEqual([]);
  });

  it('拿圖後還沒有結果時等待，逾時記為結果不明並繼續下一張', async () => {
    await addOrder(2);
    const first = (await printer.poll())!;
    await printer.fetch(first).expect(200);
    expect(await printer.poll()).toBeNull();

    await db
      .update(orderLabelJob)
      .set({ sentAt: new Date(Date.now() - LABEL_RESULT_TIMEOUT_MS - 1000) })
      .execute();
    expect(await printer.poll()).not.toBe(first);
    expect(await statuses()).toEqual(['queued', 'unknown']);

    await printer.confirm(first);
    expect(await statuses()).toEqual(['printed', 'queued']);
  });

  it('下載失敗的重送；圖有問題的記下代碼，不擋住下一張', async () => {
    await addOrder(2);
    const token = (await printer.poll())!;
    await printer.fetch(token).expect(200);
    await printer.confirm(token, '520 Download timeout');

    expect(await printer.poll()).toBe(token);
    await printer.fetch(token).expect(200);
    await printer.confirm(token, '511 Decoding error');

    expect(await printer.poll()).not.toBe(token);
    expect(await jobs()).toContainEqual({
      errorCode: '511',
      status: 'unknown',
    });
  });

  it('不支援的格式回 415，沒有的工作回 404', async () => {
    await printer.fetch('missing').expect(404);
    await printer.fetch('missing', 'text/plain').expect(415);
  });

  it('沒帶帳密、密碼錯誤或重設後的舊密碼都回 401', async () => {
    const response = await request(app.getHttpServer()).post(URL).expect(401);
    expect(response.headers['www-authenticate']).toMatch(/^Basic /);
    await new SimulatedPrinter(app, { ...credentials, password: 'wrong' })
      .fetch('x')
      .expect(401);

    const renewed = await service.register(ORG);
    await printer.fetch('x').expect(401);
    await new SimulatedPrinter(app, renewed).fetch('x').expect(404);
    expect(renewed.id).toBe(credentials.id);
    expect(renewed.url).toBe('https://api.test/api/printers/cloudprnt');
  });

  it('發票印表機的帳密不能用在標籤機', async () => {
    await client.exec("update printer set purpose = 'invoice'");

    await printer.fetch('x').expect(401);
  });

  it('內容看不懂的輪詢回 400', async () => {
    await request(app.getHttpServer())
      .post(URL)
      .auth(credentials.username, credentials.password)
      .send({ hello: 1 })
      .expect(400);
  });

  it('移除標籤機時取消排隊中的杯貼，舊帳密失效', async () => {
    await addOrder(2);
    const token = (await printer.poll())!;
    await printer.fetch(token).expect(200);

    await service.remove(ORG);

    expect(await statuses()).toEqual(['cancelled', 'unknown']);
    expect(await service.getPrinter(ORG)).toBeNull();
    await printer.fetch(token).expect(401);
  });
});
