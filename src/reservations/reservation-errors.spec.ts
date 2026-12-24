import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { reservationErrorCodes } from './reservation-errors.js';

describe('reservationErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { reservations } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { reservations: Record<string, unknown> };

    for (const code of reservationErrorCodes)
      expect(reservations[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
