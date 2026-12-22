import { PGlite } from '@electric-sql/pglite';
import { ServiceUnavailableException } from '@nestjs/common';
import { ScheduleModule, SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import * as schema from '../db/schema/index.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { DonateCodesService } from './donate-codes.service.js';

describe('DonateCodesService', () => {
  let client: PGlite;
  let db: DrizzleDB;
  let service: DonateCodesService;

  beforeAll(async () => {
    client = createPGlite();
    const pglite = drizzle(client, { schema });
    await migrate(pglite, { migrationsFolder: './drizzle' });
    db = pglite as unknown as DrizzleDB;
  }, 120_000);

  afterAll(() => client.close());

  beforeEach(async () => {
    await client.query('delete from donate_code');
    service = new DonateCodesService(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('每週更新不受 CRON_ENABLED 限制：清單只存在本行程的記憶體', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify([{ donateCode: '919', donateNm: '協會' }])),
    );
    const app = await Test.createTestingModule({
      imports: [ScheduleModule.forRoot()],
      providers: [DonateCodesService, { provide: DRIZZLE, useValue: db }],
    }).compile();
    await app.init();

    const jobs = [...app.get(SchedulerRegistry).getCronJobs().values()];
    expect(jobs.map(({ isActive }) => isActive)).toEqual([true]);

    await app.close();
  });

  it('電子發票 API 沒有回應時逾時放棄，保留原本的捐贈碼', async () => {
    const loaded = [{ donateCode: '919', donateNm: '社團法人範例協會' }];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(loaded)),
    );
    await service.refresh();
    expect(service.getAll()).toEqual(loaded);

    const timeout = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(timeout.signal);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(init.signal?.reason),
            ),
          ),
      );

    const refresh = service.refresh();
    timeout.abort(new DOMException('timed out', 'TimeoutError'));
    await refresh;

    expect(timeoutSpy).toHaveBeenCalledWith(30_000);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ signal: timeout.signal }),
    );
    expect(service.getAll()).toEqual(loaded);
  });

  it('上次更新失敗時重試，成功後不再重試', async () => {
    const loaded = [{ donateCode: '919', donateNm: '社團法人範例協會' }];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify(loaded)));

    await service.refresh();
    expect(() => service.getAll()).toThrow(ServiceUnavailableException);

    await service.retryFailedRefresh();
    expect(service.getAll()).toEqual(loaded);

    await service.retryFailedRefresh();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('上次更新成功時不重試', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify([{ donateCode: '919', donateNm: '社團法人範例協會' }]),
        ),
      );

    await service.refresh();
    await service.retryFailedRefresh();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('還沒取得清單時回 503，不回空陣列', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      new TypeError('fetch failed'),
    );

    await service.refresh();

    expect(() => service.getAll()).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'donateCodesUnavailable' }),
      }),
    );
  });

  it('電子發票 API 回傳空清單時保留原本的捐贈碼並稍後重試', async () => {
    const loaded = [{ donateCode: '919', donateNm: '社團法人範例協會' }];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(loaded)))
      .mockResolvedValueOnce(new Response('[]'))
      .mockResolvedValueOnce(new Response(JSON.stringify(loaded)));

    await service.refresh();
    await service.refresh();
    expect(service.getAll()).toEqual(loaded);

    await service.retryFailedRefresh();
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('電子發票平台連不上時，重新開機仍用上次存下的捐贈碼', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { donateCode: '919', donateNm: '社團法人範例協會' },
          {
            donateCode: '8585',
            donateNm: '財團法人範例基金會',
            donateShortNm: '範例',
          },
          { donateCode: '919', donateNm: '社團法人範例協會' },
        ]),
      ),
    );
    await service.onModuleInit();

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Forbidden', { status: 403 }),
    );
    const restarted = new DonateCodesService(db);
    await restarted.onModuleInit();

    expect(restarted.getAll()).toEqual([
      {
        donateCode: '8585',
        donateNm: '財團法人範例基金會',
        donateShortNm: '範例',
      },
      { donateCode: '919', donateNm: '社團法人範例協會' },
    ]);
  });

  it('已有存下的捐贈碼時，電子發票平台沒有回應也不拖住啟動', async () => {
    await db.insert(schema.donateCode).values({ code: '919', name: '協會' });
    let respond!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }),
    );

    await service.onModuleInit();
    expect(service.getAll()).toEqual([{ donateCode: '919', donateNm: '協會' }]);

    respond(
      new Response(
        JSON.stringify([{ donateCode: '25885', donateNm: '新協會' }]),
      ),
    );
    await vi.waitFor(async () =>
      expect(await db.select().from(schema.donateCode)).toMatchObject([
        { code: '25885' },
      ]),
    );
    expect(service.getAll()).toEqual([
      { donateCode: '25885', donateNm: '新協會' },
    ]);
  });

  it('更新成功時以新清單取代存下的捐贈碼', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ donateCode: '919', donateNm: '舊協會' }]),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ donateCode: '25885', donateNm: '新協會' }]),
        ),
      );
    await service.refresh();
    await service.refresh();

    const restarted = new DonateCodesService(db);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new TypeError('fetch failed'),
    );
    await restarted.onModuleInit();

    expect(restarted.getAll()).toEqual([
      { donateCode: '25885', donateNm: '新協會' },
    ]);
  });
});
