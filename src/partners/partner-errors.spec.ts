import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { partnerErrorCodes } from './partner-errors.js';

describe('partnerErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { partners } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { partners: Record<string, unknown> };

    for (const code of partnerErrorCodes)
      expect(partners[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
