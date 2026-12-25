import { BadRequestException } from '@nestjs/common';

import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { dineInTableToken } from './order-qr-token.js';
import { OrderQrService } from './order-qr.service.js';

const ORG_ID = 'org-1';
const QR_SECRET = 'qr-secret';

const createService = (tableNumbers = [1, 3, 12]) => {
  const rows = [{ id: ORG_ID, secret: QR_SECRET, slug: 'shop' }];
  const query = {
    from: () => query,
    innerJoin: () => query,
    leftJoin: () => query,
    limit: () => Promise.resolve(rows),
    where: () => Object.assign(Promise.resolve(rows), query),
  };
  const db = {
    query: {
      diningTable: {
        findMany: () =>
          Promise.resolve(tableNumbers.map((tableNumber) => ({ tableNumber }))),
      },
    },
    select: vi.fn(() => query),
  };
  return new OrderQrService(db as unknown as DrizzleDB);
};

describe('OrderQrService', () => {
  describe('getDineInTableToken', () => {
    it.each([1, 12])('signs table %i', async (tableNumber) => {
      await expect(
        createService().getDineInTableToken('shop', tableNumber),
      ).resolves.toEqual({
        token: dineInTableToken(ORG_ID, QR_SECRET, tableNumber),
      });
    });

    it.each([0, 2, 13])(
      'rejects table %i, which the store does not have',
      async (tableNumber) => {
        await expect(
          createService().getDineInTableToken('shop', tableNumber),
        ).rejects.toBeInstanceOf(BadRequestException);
      },
    );

    it('rejects every table when dine-in is not open', async () => {
      await expect(
        createService([]).getDineInTableToken('shop', 1),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('scan', () => {
    const scan = (tableNumbers: number[], tableNumber: number) =>
      createService(tableNumbers).scan('shop', {
        mode: 'dineIn',
        tableNumber,
        tableToken: dineInTableToken(ORG_ID, QR_SECRET, tableNumber),
      });

    it('issues a session for an open table', async () => {
      expect((await scan([1, 12], 12))?.issued?.session).toMatchObject({
        mode: 'dineIn',
        tableNumber: 12,
      });
    });

    it.each([
      ['of a removed table', [1, 12], 2],
      ['when dine-in is not open', [], 1],
    ])(
      'refuses a printed table QR code %s',
      async (_, tableNumbers, tableNumber) => {
        expect(await scan(tableNumbers, tableNumber)).toEqual({
          issued: null,
          slug: 'shop',
        });
      },
    );
  });
});
