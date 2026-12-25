import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import { auditLog } from '../db/schema/audit.js';
import * as schema from '../db/schema/index.js';
import { supplier } from '../db/schema/inventory.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { SupplierImportService } from './supplier-import.service.js';

const ORG = 'org';
const ACTOR = { id: 'amy', name: 'Amy', email: 'amy@example.com' };

const csv = (...lines: string[]) => Buffer.from(lines.join('\r\n'));

describe('SupplierImportService', () => {
  let client: PGlite;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let service: SupplierImportService;

  const run = (
    file: Buffer,
    options: Partial<Parameters<SupplierImportService['import']>[2]> = {},
  ) =>
    service.import(ORG, file, {
      canCreate: true,
      canUpdate: true,
      actor: ACTOR,
      ...options,
    });

  const suppliers = () =>
    db
      .select()
      .from(supplier)
      .where(eq(supplier.organizationId, ORG))
      .orderBy(supplier.name);

  beforeAll(async () => {
    client = createPGlite();
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new SupplierImportService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    await client.exec('truncate audit_log, supplier, organization cascade');
    await client.query(
      `insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values ($1, 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段')`,
      [ORG],
    );
    await db.insert(supplier).values({
      id: 'uji',
      name: '宇治',
      organizationId: ORG,
      telephone: '02-1111-1111',
      note: '舊備註',
    });
  });

  it('範本可以原樣匯入', async () => {
    await expect(
      run(Buffer.from(service.template()), { dryRun: true }),
    ).resolves.toEqual({
      rows: [{ row: 2, action: 'create', errors: [], name: '全國食材廣場' }],
    });
  });

  it('dryRun 只回傳每列結果，不寫入', async () => {
    const result = await run(
      csv('name,telephone', '宇治,02-2222-2222', '全國食材廣場,'),
      { dryRun: true },
    );

    expect(result.rows).toEqual([
      { row: 2, action: 'update', errors: [], name: '宇治' },
      { row: 3, action: 'create', errors: [], name: '全國食材廣場' },
    ]);
    expect(await suppliers()).toMatchObject([
      { id: 'uji', telephone: '02-1111-1111' },
    ]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('逐列回報 DTO 的錯誤，任一列有錯就整個檔案都不寫入', async () => {
    const file = csv(
      'name,email,leadDays,uniformInvoice',
      '全國食材廣場,order@example.com,3,TRUE',
      '宇治,not-an-email,abc,maybe',
      ',,,',
      ' ,a@example.com,,',
    );

    expect((await run(file, { dryRun: true })).rows).toEqual([
      { row: 2, action: 'create', errors: [], name: '全國食材廣場' },
      {
        row: 3,
        name: '宇治',
        action: 'error',
        errors: [
          ['email', 'importValueInvalid'],
          ['leadDays', 'importValueInvalid'],
          ['uniformInvoice', 'importValueNotAllowed'],
        ].map(([column, code]) => ({ column, code, message: code })),
      },
      {
        row: 5,
        action: 'error',
        errors: [
          {
            column: 'name',
            code: 'importValueRequired',
            message: 'importValueRequired',
          },
        ],
      },
    ]);
    await expect(run(file)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'importRowsInvalid',
        rows: expect.arrayContaining([
          expect.objectContaining({ row: 3, action: 'error' }),
        ]),
      }),
    });
    expect(await suppliers()).toHaveLength(1);
  });

  it('標題列以外的未知欄位與欄數不符的列都算錯誤', async () => {
    const { rows } = await run(csv('name,fax', '甲,1', '乙'), {
      dryRun: true,
    });

    expect(rows.map(({ errors }) => errors.map(({ code }) => code))).toEqual([
      ['importValueInvalid'],
      ['importColumnCountMismatch'],
    ]);
  });

  it('同名的供應商就更新並記錄異動、留白的欄位不改，沒有就新增', async () => {
    const { rows } = await run(
      csv(
        'name,telephone,note,leadDays',
        '宇治 ,02-2222-2222,,5',
        '"全國,食材廣場",,"第一行\r\n第二行",',
      ),
    );

    expect(rows.map(({ action }) => action)).toEqual(['update', 'create']);
    expect(
      (await suppliers()).sort((a, b) => b.name.length - a.name.length),
    ).toMatchObject([
      {
        name: '全國,食材廣場',
        telephone: null,
        note: '第一行\r\n第二行',
        uniformInvoice: false,
      },
      {
        id: 'uji',
        name: '宇治',
        telephone: '02-2222-2222',
        note: '舊備註',
        leadDays: 5,
      },
    ]);
    expect(
      await db
        .select({
          action: auditLog.action,
          resourceId: auditLog.resourceId,
          resourceLabel: auditLog.resourceLabel,
          changes: auditLog.changes,
          actorEmail: auditLog.actorEmail,
        })
        .from(auditLog)
        .orderBy(auditLog.action),
    ).toEqual([
      expect.objectContaining({
        action: 'create',
        resourceLabel: '全國,食材廣場',
        actorEmail: ACTOR.email,
      }),
      {
        action: 'update',
        resourceId: 'uji',
        resourceLabel: '宇治',
        actorEmail: ACTOR.email,
        changes: {
          telephone: { before: '02-1111-1111', after: '02-2222-2222' },
          leadDays: { before: null, after: 5 },
        },
      },
    ]);
  });

  it('檔案內同名或既有資料有多筆同名時不知道要寫到哪一筆', async () => {
    await db
      .insert(supplier)
      .values({ id: 'uji-2', name: '宇治', organizationId: ORG });

    const { rows } = await run(csv('name', '甲', '甲', '宇治'), {
      dryRun: true,
    });

    expect(rows.map(({ errors }) => errors.map(({ code }) => code))).toEqual([
      [],
      ['importNameDuplicated'],
      ['importNameAmbiguous'],
    ]);
  });

  it('寫入途中失敗時整批回滾', async () => {
    await expect(
      run(csv('name,note', '甲,ok', '宇治,ok', '乙,"\u0000"')),
    ).rejects.toThrow();

    expect(await suppliers()).toMatchObject([{ id: 'uji', note: '舊備註' }]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('缺少新增或更新權限時拒絕需要它的檔案', async () => {
    await expect(
      run(csv('name', '甲'), { dryRun: true, canCreate: false }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      run(csv('name', '宇治'), { dryRun: true, canUpdate: false }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      run(csv('name', '宇治'), { dryRun: true, canCreate: false }),
    ).resolves.toMatchObject({ rows: [{ action: 'update' }] });
  });

  it.each([
    [
      '不是 UTF-8',
      Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0xff]),
      'importFileNotUtf8',
    ],
    ['標題列有重複的欄位', csv('name,name', 'a,b'), 'importFileMalformed'],
    ['引號沒有閉合', csv('name', '"a'), 'importFileMalformed'],
    ['空檔案', Buffer.from(''), 'importFileMalformed'],
  ])('%s時拒絕整個檔案', async (_, file, code) => {
    await expect(run(file, { dryRun: true })).rejects.toMatchObject({
      response: expect.objectContaining({ code }),
    });
  });
});
