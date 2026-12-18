import type { QrCardPdfService } from '../orders/qr-card-pdf.service.js';

import { WaitlistController } from './waitlist.controller.js';
import type { WaitlistService } from './waitlist.service.js';

describe('WaitlistController.createTicketByStaff', () => {
  const createTicket = vi.fn().mockResolvedValue({});
  const controller = new WaitlistController(
    {} as QrCardPdfService,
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
