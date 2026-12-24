import type { Request, Response } from 'express';
import type { UserSession } from '@thallesp/nestjs-better-auth';

import { ORDER_QR_SESSION_COOKIE } from '../orders/order-qr-token.js';
import type { QrCardPdfService } from '../orders/qr-card-pdf.service.js';
import type { QrCardPrintService } from '../orders/qr-card-print.service.js';
import { TABLET_DEVICE_COOKIE } from '../tablets/tablet-credentials.js';
import type { TabletsService } from '../tablets/tablets.service.js';

import { WAITLIST_QR_SESSION_COOKIE } from './waitlist-qr-token.js';
import { WaitlistController } from './waitlist.controller.js';
import type { WaitlistService } from './waitlist.service.js';

describe('WaitlistController.createTicketByStaff', () => {
  const createTicket = vi.fn().mockResolvedValue({});
  const controller = new WaitlistController(
    {} as QrCardPdfService,
    {} as QrCardPrintService,
    {} as TabletsService,
    { createTicket } as unknown as WaitlistService,
  );
  const dto = { name: '王小明', partySize: 2, phoneNumber: '+886912345678' };

  beforeEach(() => createTicket.mockClear());

  it('stores the language the staff picked instead of the staff’s own', async () => {
    await controller.createTicketByStaff(
      'biru',
      { ...dto, lang: 'ja' },
      null,
      'zh-TW',
    );

    expect(createTicket).toHaveBeenCalledWith(
      'biru',
      { ...dto, lang: 'ja' },
      null,
      'ja',
      null,
      true,
    );
  });

  it('falls back to the request language when the staff picks none', async () => {
    await controller.createTicketByStaff('biru', dto, null, 'en');

    expect(createTicket).toHaveBeenCalledWith(
      'biru',
      dto,
      null,
      'en',
      null,
      true,
    );
  });
});

describe('WaitlistController.createTicket', () => {
  const tablet = { id: 'tablet' };
  const createTicket = vi.fn().mockResolvedValue({});
  const controller = new WaitlistController(
    {} as QrCardPdfService,
    {} as QrCardPrintService,
    {
      findByCredential: vi.fn((credential: unknown) =>
        Promise.resolve(credential === 'paired' ? tablet : null),
      ),
    } as unknown as TabletsService,
    {
      createTicket,
      renewQrSession: vi.fn().mockResolvedValue(null),
    } as unknown as WaitlistService,
  );
  const dto = { name: '王小明', partySize: 2, phoneNumber: '+886912345678' };

  it.each([
    ['paired', null, tablet],
    ['revoked', 'user', null],
  ])(
    'tablet credential %s takes the ticket as user %s',
    async (credential, userId, expectedTablet) => {
      await controller.createTicket(
        'biru',
        dto,
        null,
        'zh-TW',
        { user: { id: 'user' } } as UserSession,
        { cookies: { [TABLET_DEVICE_COOKIE]: credential } } as Request,
        {} as Response,
      );

      expect(createTicket).toHaveBeenLastCalledWith(
        'biru',
        dto,
        userId,
        'zh-TW',
        null,
        false,
        undefined,
        expectedTablet,
      );
    },
  );
});

describe('WaitlistController.rejoin', () => {
  const tablet = { id: 'tablet' };
  const rejoinQueue = vi.fn().mockResolvedValue({ ticket: null });
  const controller = new WaitlistController(
    {} as QrCardPdfService,
    {} as QrCardPrintService,
    {
      findByCredential: vi.fn((credential: unknown) =>
        Promise.resolve(credential === 'paired' ? tablet : null),
      ),
    } as unknown as TabletsService,
    { rejoinQueue } as unknown as WaitlistService,
  );

  it.each([
    ['paired', null, tablet],
    [undefined, 'user', null],
  ])(
    'tablet credential %s rejoins as user %s',
    async (credential, userId, expectedTablet) => {
      await controller.rejoin(
        'biru',
        { ticketIds: ['ticket'] },
        { user: { id: 'user' } } as UserSession,
        {
          cookies: {
            [TABLET_DEVICE_COOKIE]: credential,
            [WAITLIST_QR_SESSION_COOKIE]: 'qr-session',
          },
        } as unknown as Request,
      );

      expect(rejoinQueue).toHaveBeenLastCalledWith(
        'biru',
        ['ticket'],
        userId,
        'qr-session',
        expectedTablet,
      );
    },
  );
});

describe('WaitlistController.seatAtTable', () => {
  const tablet = { id: 'tablet' };
  const seatAtTable = vi.fn().mockResolvedValue({ tickets: [] });
  const controller = new WaitlistController(
    {} as QrCardPdfService,
    {} as QrCardPrintService,
    {
      findByCredential: vi.fn((credential: unknown) =>
        Promise.resolve(credential === 'paired' ? tablet : null),
      ),
    } as unknown as TabletsService,
    { seatAtTable } as unknown as WaitlistService,
  );

  it.each([
    ['paired', null, tablet],
    [undefined, 'user', null],
  ])(
    'tablet credential %s seats as user %s',
    async (credential, userId, expectedTablet) => {
      await controller.seatAtTable(
        'biru',
        { ticketIds: ['ticket'] },
        { user: { id: 'user' } } as UserSession,
        {
          cookies: {
            [ORDER_QR_SESSION_COOKIE]: 'qr-session',
            [TABLET_DEVICE_COOKIE]: credential,
          },
        } as unknown as Request,
      );

      expect(seatAtTable).toHaveBeenLastCalledWith(
        'biru',
        'qr-session',
        ['ticket'],
        userId,
        expectedTablet,
      );
    },
  );
});
