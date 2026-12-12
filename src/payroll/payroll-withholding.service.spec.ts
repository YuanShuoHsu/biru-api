import { NotFoundException } from '@nestjs/common';

import type { AttendanceActor } from '../attendance/attendance-actor.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { PayrollWithholdingService } from './payroll-withholding.service.js';

describe('PayrollWithholdingService.nonResidentFile', () => {
  it('answers a date without non-resident payments with its own not found code', async () => {
    const service = new PayrollWithholdingService({} as DrizzleDB);
    const internals = service as unknown as Record<string, unknown>;
    internals.unitOf = vi.fn().mockResolvedValue({ id: 'unit' });
    internals.statements = vi.fn().mockResolvedValue([]);
    internals.people = vi
      .fn()
      .mockResolvedValue({ employees: [], identityOf: () => undefined });

    const error: unknown = await service
      .nonResidentFile(
        { organizationId: 'org' } as AttendanceActor,
        '2026-11-05',
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({
      code: 'nonResidentPaymentNotFound',
    });
  });
});

describe('PayrollWithholdingService.file', () => {
  const actor = { organizationId: 'org', userId: 'user' } as AttendanceActor;

  const setup = (unit: unknown) => {
    const values = vi.fn();
    const db = {
      transaction: vi.fn((run: (tx: unknown) => unknown) =>
        run({ insert: () => ({ values }) }),
      ),
    };
    const service = new PayrollWithholdingService(db as unknown as DrizzleDB);
    const internals = service as unknown as Record<string, unknown>;
    internals.unitOf = vi.fn().mockResolvedValue(unit);
    internals.annualRows = vi.fn().mockResolvedValue({ residentRows: [] });
    return { service, values };
  };

  it('records who exported the filing file and for which year', async () => {
    const { service, values } = setup({
      businessNumber: '12345675',
      taxOfficeCode: 'A03',
      taxRegistrationNumber: '123456789',
      name: 'Biru',
      address: 'Taipei',
      agentName: 'Owner',
      representativeName: 'Owner',
      contactName: 'Owner',
      contactPhone: '0212345678',
      contactEmail: 'owner@example.com',
    });

    await service.file(actor, 2026);

    expect(values).toHaveBeenCalledWith([
      expect.objectContaining({
        organizationId: 'org',
        actorId: 'user',
        action: 'payroll.withholdingFile.export',
        resourceId: 'org',
        changes: { year: 2026, rowCount: 0 },
      }),
    ]);
  });

  it('records nothing when the file cannot be produced', async () => {
    const { service, values } = setup(undefined);

    await expect(service.file(actor, 2026)).rejects.toThrow();
    expect(values).not.toHaveBeenCalled();
  });
});

describe('PayrollWithholdingService.mine', () => {
  it("asks for only the caller's own tax identity and certificate requests", async () => {
    const where = vi
      .fn()
      .mockResolvedValue([
        { id: 'employee', name: 'Amy', legalStatus: 'resident' },
      ]);
    const db = {
      select: () => ({ from: () => ({ innerJoin: () => ({ where }) }) }),
    };
    const service = new PayrollWithholdingService(db as unknown as DrizzleDB);
    const internals = service as unknown as Record<string, unknown>;
    internals.unitOf = vi.fn().mockResolvedValue({ id: 'unit' });
    const people = vi.fn().mockResolvedValue({
      identityOf: () => undefined,
      requested: () => false,
    });
    internals.people = people;
    internals.statements = vi.fn().mockResolvedValue([]);

    await expect(
      service.mine({
        organizationId: 'org',
        userId: 'user',
      } as AttendanceActor),
    ).resolves.toEqual([]);
    expect(people).toHaveBeenCalledWith('org', 'employee');
  });
});
