import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { serviceCallErrorCodes } from './service-call-errors.js';

describe('serviceCallErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { serviceCalls } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { serviceCalls: Record<string, unknown> };

    for (const code of serviceCallErrorCodes)
      expect(serviceCalls[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
