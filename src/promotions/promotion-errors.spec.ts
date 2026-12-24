import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { promotionErrorCodes } from './promotion-errors.js';

describe('promotionErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { promotions } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { promotions: Record<string, unknown> };

    for (const code of promotionErrorCodes)
      expect(promotions[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
