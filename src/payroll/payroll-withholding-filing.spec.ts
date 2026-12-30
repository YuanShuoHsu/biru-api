import type { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { createPGlite } from '../../test/pglite.js';
import type { AttendanceActor } from '../attendance/attendance-actor.js';
import * as schema from '../db/schema/index.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import type { PayrollTaxIdentityDto } from './dto/payroll-withholding.dto.js';
import { PayrollWithholdingService } from './payroll-withholding.service.js';

const owner: AttendanceActor = {
  organizationId: 'biru',
  role: 'owner',
  userId: 'owner',
};
const otherOwner: AttendanceActor = { ...owner, organizationId: 'cafe' };
const staff = (userId: string): AttendanceActor => ({
  organizationId: 'biru',
  role: 'member',
  userId,
});

const UNIT = {
  address: '桃園市大園區中正東路1號',
  agentName: '王小明',
  businessNumber: '12345675',
  contactEmail: 'tax@example.com',
  contactName: '王小明',
  contactPhone: '03-1234567',
  name: '碧露咖啡',
  representativeName: '王小明',
  taxOfficeCode: 'H05',
  taxRegistrationNumber: '123456789',
};

const NATIONAL: PayrollTaxIdentityDto = {
  address: '桃園市中壢區1號',
  taxId: 'A123456789',
};
const RESIDENT: PayrollTaxIdentityDto = {
  address: '桃園市中壢區2號',
  foreignTaxId: 'notin',
  residenceCountryCode: 'VN',
  taxId: 'A800000014',
};
const PASSPORT: PayrollTaxIdentityDto = {
  address: '桃園市大園區3號',
  foreignTaxId: 'jp-123',
  residenceCountryCode: 'JP',
  taxId: '19900102YA',
};

// 綜合所得稅資料電子申報作業要點的所得資料欄位位置
const FIELD = {
  serial: 1,
  format: 4,
  taxId: 5,
  idType: 6,
  total: 7,
  tax: 8,
  net: 9,
  period: 18,
  pension: 19,
  issuance: 25,
  under183Days: 26,
  country: 27,
  paidMonthDay: 30,
  foreignTaxId: 31,
} as const;

const rowsOf = (content: string) =>
  content
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split('|'));

const pick = (row: string[]) =>
  Object.fromEntries(
    Object.entries(FIELD).map(([name, index]) => [name, row[index]]),
  );

describe('扣繳憑單申報（PGlite）', () => {
  let client: PGlite;
  let service: PayrollWithholdingService;

  beforeAll(async () => {
    vi.stubEnv(
      'FIELD_ENCRYPTION_KEYS',
      `v1:${Buffer.alloc(32, 1).toString('base64')}`,
    );
    client = createPGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: './drizzle' });
    service = new PayrollWithholdingService(db as unknown as DrizzleDB);
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.close();
  });

  beforeEach(async () => {
    vi.useFakeTimers({
      now: new Date('2027-01-15T12:00:00+08:00'),
      toFake: ['Date'],
    });
    await client.exec(`
      truncate organization, "user" cascade;
      insert into organization (id, name, slug, created_at, address_country, address_locality, address_region, street_address) values
        ('biru', 'Biru', 'biru', now(), 'TW', '桃園市', '大園區', '中正東路一段'),
        ('cafe', 'Cafe', 'cafe', now(), 'TW', '桃園市', '大園區', '中正東路一段');
      insert into "user" (id, name, first_name, email) values
        ('owner', 'Owner', 'Owner', 'owner@example.com'),
        ('amy', '陳小美', '小美', 'amy@example.com'),
        ('binh', 'Nguyen Binh', 'Binh', 'binh@example.com'),
        ('yamada', 'Yamada Taro', 'Taro', 'yamada@example.com');
      insert into attendance_employee (id, organization_id, user_id, hired_at, birth_date, legal_status) values
        ('emp-amy', 'biru', 'amy', '2026-01-01T00:00:00+08:00', '1995-05-05', 'national'),
        ('emp-binh', 'biru', 'binh', '2026-01-01T00:00:00+08:00', '1998-08-08', 'foreignStudent'),
        ('emp-yamada', 'biru', 'yamada', '2026-01-01T00:00:00+08:00', '1990-01-02', 'foreignStudent');
    `);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pay = (
    employee: string,
    month: string,
    paidOn: string,
    {
      nonResident = false,
      pension = 0,
      retirement = 0,
      retirementTax = 0,
      salary,
      status = 'published',
      tax,
    }: {
      nonResident?: boolean;
      pension?: number;
      retirement?: number;
      retirementTax?: number;
      salary: number;
      status?: string;
      tax: number;
    },
  ) => {
    const cents = (dollars: number) => String(dollars * 100);
    const lines = [
      { amountCents: cents(salary), code: 'base', kind: 'earning' },
      { amountCents: cents(retirement), code: 'severancePay', kind: 'earning' },
      { amountCents: cents(tax), code: 'withholding', kind: 'deduction' },
      {
        amountCents: cents(pension),
        code: 'voluntaryPension',
        kind: 'deduction',
      },
      {
        amountCents: cents(retirementTax),
        code: 'retirementWithholding',
        kind: 'deduction',
      },
    ];
    return client.query(
      `insert into payroll_statement (id, organization_id, employee_id, employee_name, month, status, snapshot, reason, idempotency_key, created_by, paid_on)
       values ($1, 'biru', $2, $2, $3, $4, $5, 'initial', $1, 'owner', $6)`,
      [
        `${employee}-${month}`,
        employee,
        month,
        status,
        JSON.stringify({
          grossCents: cents(salary + retirement),
          lines,
          nonResident,
          retirementIncomeCents: cents(retirement),
        }),
        paidOn,
      ],
    );
  };

  const setUp = async () => {
    await service.saveUnit(owner, UNIT);
    await service.saveTaxIdentity(owner, 'emp-amy', NATIONAL);
    await service.saveTaxIdentity(owner, 'emp-binh', RESIDENT);
    await service.saveTaxIdentity(owner, 'emp-yamada', PASSPORT);
  };

  it('年度申報檔把本國籍與住滿 183 天的外籍員工分開標示，退職所得另列一筆', async () => {
    await setUp();
    await pay('emp-amy', '2026-01', '2026-02-05', {
      pension: 1000,
      salary: 30000,
      tax: 1500,
    });
    await pay('emp-amy', '2026-02', '2026-03-05', { salary: 30000, tax: 0 });
    await pay('emp-binh', '2026-03', '2026-04-05', {
      retirement: 20000,
      retirementTax: 1200,
      salary: 28000,
      tax: 1400,
    });

    const { content, fileName } = await service.file(owner, 2026);
    const rows = rowsOf(content);

    expect(fileName).toBe('12345675.115.U8');
    expect(rows.map(({ length }) => length)).toEqual([32, 32, 32, 26, 26, 18]);
    expect(pick(rows[0])).toEqual({
      country: 'VN',
      foreignTaxId: 'NOTIN',
      format: '50',
      idType: '3',
      issuance: '1',
      net: '26600',
      paidMonthDay: '0115',
      pension: '0',
      period: '1150311503',
      serial: '00000000',
      tax: '1400',
      taxId: 'A800000014',
      total: '28000',
      under183Days: '',
    });
    expect(pick(rows[1])).toMatchObject({
      country: '',
      foreignTaxId: '',
      format: '50',
      idType: '0',
      pension: '1000',
      period: '1150111502',
      tax: '1500',
      taxId: 'A123456789',
      total: '59000',
    });
    expect(pick(rows[2])).toMatchObject({
      format: '93',
      idType: '3',
      net: '18800',
      tax: '1200',
      total: '20000',
    });
    expect(rows[3].slice(1, 11)).toEqual([
      'ZZ000001',
      '12345675',
      '9',
      '1',
      '1',
      '3',
      '',
      '2',
      '87000',
      '2900',
    ]);
    expect(rows[4].slice(1, 11)).toEqual([
      'ZZ000001',
      '12345675',
      '9',
      '1',
      '1',
      '9',
      '',
      '1',
      '20000',
      '1200',
    ]);
  });

  it('只計入當年度給付且已發布的薪資，跨年給付算在給付年度', async () => {
    await setUp();
    await pay('emp-amy', '2025-12', '2026-01-05', { salary: 10000, tax: 0 });
    await pay('emp-amy', '2026-11', '2026-12-05', { salary: 20000, tax: 0 });
    await pay('emp-amy', '2026-12', '2027-01-05', { salary: 40000, tax: 0 });
    await pay('emp-amy', '2026-10', '2026-11-05', {
      salary: 80000,
      status: 'reviewed',
      tax: 0,
    });

    const { certificates } = await service.summary(owner, 2026);

    expect(certificates).toEqual([
      expect.objectContaining({
        employeeId: 'emp-amy',
        periodFrom: '2025-12',
        periodTo: '2026-11',
        salaryCents: '3000000',
      }),
    ]);
  });

  it('非居住者按每次給付申報，期限是給付當日起算第 10 天，不併入年度申報', async () => {
    await setUp();
    await pay('emp-yamada', '2026-01', '2026-02-25', {
      nonResident: true,
      salary: 30000,
      tax: 1800,
    });
    await pay('emp-yamada', '2026-02', '2026-03-05', {
      nonResident: true,
      salary: 50000,
      tax: 9000,
    });

    const summary = await service.summary(owner, 2026);
    expect(summary.certificates).toEqual([]);
    expect(summary.nonResidentPayments).toEqual([
      expect.objectContaining({
        deadline: '2026-03-06',
        identityComplete: true,
        paymentDate: '2026-02-25',
        salaryWithholdingCents: '180000',
        taxIdMasked: '199****2YA',
      }),
      expect.objectContaining({
        deadline: '2026-03-14',
        paymentDate: '2026-03-05',
      }),
    ]);

    const { content, fileName } = await service.nonResidentFile(
      owner,
      '2026-02-25',
    );
    const rows = rowsOf(content);

    expect(fileName).toBe('12345675.1150225.U8');
    expect(rows).toHaveLength(3);
    expect(pick(rows[0])).toMatchObject({
      country: 'JP',
      foreignTaxId: 'JP-123',
      idType: '7',
      issuance: '2',
      paidMonthDay: '0225',
      tax: '1800',
      taxId: '19900102YA',
      total: '30000',
      under183Days: 'N',
    });
    expect(rows[1].slice(1, 6)).toEqual([
      'ZZ000002',
      '12345675',
      '9',
      '2',
      '1',
    ]);
    await expect(
      service.nonResidentFile(owner, '2026-02-26'),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('員工申請憑單後改為填發，重複申請不會出錯，也只影響申請的年度', async () => {
    await setUp();
    await pay('emp-amy', '2026-01', '2026-02-05', { salary: 30000, tax: 0 });
    await pay('emp-binh', '2026-01', '2026-02-05', { salary: 28000, tax: 0 });
    const issuances = async () =>
      Object.fromEntries(
        rowsOf((await service.file(owner, 2026)).content)
          .slice(0, 2)
          .map(pick)
          .map(({ issuance, taxId }) => [taxId, issuance]),
      );

    await service.requestCertificate(staff('amy'), 2025);
    await expect(issuances()).resolves.toEqual({
      A123456789: '1',
      A800000014: '1',
    });

    await service.requestCertificate(staff('amy'), 2026);
    await service.requestCertificate(staff('amy'), 2026);
    await expect(issuances()).resolves.toEqual({
      A123456789: '2',
      A800000014: '1',
    });
    await expect(service.mine(staff('amy'))).resolves.toEqual([
      expect.objectContaining({ requested: true, year: 2026 }),
    ]);
    await expect(service.mine(staff('binh'))).resolves.toEqual([
      expect.objectContaining({ requested: false, taxId: 'A800000014' }),
    ]);
  });

  it('超過 1 月底才產生的年度申報檔一律填發', async () => {
    await setUp();
    await pay('emp-amy', '2026-01', '2026-02-05', { salary: 30000, tax: 0 });
    const issuance = async () =>
      pick(rowsOf((await service.file(owner, 2026)).content)[0]).issuance;

    vi.setSystemTime(new Date('2027-01-31T23:59:59+08:00'));
    await expect(issuance()).resolves.toBe('1');
    vi.setSystemTime(new Date('2027-02-01T00:00:00+08:00'));
    await expect(issuance()).resolves.toBe('2');
  });

  it('外籍員工沒填居住地國與稅務識別碼、或證號不符時不能儲存', async () => {
    await expect(
      service.saveTaxIdentity(owner, 'emp-binh', {
        address: '桃園市',
        taxId: 'A800000014',
      }),
    ).rejects.toMatchObject({
      response: { code: 'foreignTaxIdentityRequired' },
    });
    for (const [employeeId, dto] of [
      ['emp-binh', { ...RESIDENT, taxId: 'A800000015' }],
      ['emp-yamada', { ...PASSPORT, taxId: '19900103YA' }],
      ['emp-amy', { ...NATIONAL, taxId: 'A800000014' }],
    ] as const)
      await expect(
        service.saveTaxIdentity(owner, employeeId, dto),
      ).rejects.toMatchObject({ response: { code: 'invalidTaxId' } });
  });

  it('居住者只登記護照衍生碼時不能產生年度申報檔', async () => {
    await setUp();
    await pay('emp-yamada', '2026-01', '2026-02-05', { salary: 30000, tax: 0 });

    await expect(service.summary(owner, 2026)).resolves.toMatchObject({
      certificates: [{ idType: '3', identityComplete: false }],
    });
    await expect(service.file(owner, 2026)).rejects.toMatchObject({
      response: { code: 'taxIdentityRequired' },
    });
  });

  it('證號與地址加密存放，異動紀錄只留遮罩後的證號', async () => {
    await service.saveTaxIdentity(owner, 'emp-binh', RESIDENT);

    const { rows } = await client.query(
      `select row_to_json(i)::text || (select string_agg(a.changes::text, '') from attendance_audit a) as stored from payroll_tax_identity i`,
    );
    const [{ stored }] = rows as { stored: string }[];
    expect(stored).not.toContain('A800000014');
    expect(stored).not.toContain(RESIDENT.address);
    expect(stored).toContain('A80****014');
  });

  it('別家店看不到也改不到這家店的扣繳資料', async () => {
    await setUp();
    await pay('emp-amy', '2026-01', '2026-02-05', { salary: 30000, tax: 0 });

    await expect(service.summary(otherOwner, 2026)).resolves.toEqual({
      certificates: [],
      nonResidentPayments: [],
      unit: null,
      year: 2026,
    });
    await expect(
      service.saveTaxIdentity(otherOwner, 'emp-amy', NATIONAL),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.requestCertificate(
        { ...staff('amy'), organizationId: 'cafe' },
        2026,
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.mine({ ...staff('amy'), organizationId: 'cafe' }),
    ).resolves.toEqual([]);
  });
});
