import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { tabletErrorCodes } from './tablet-errors.js';

describe('tabletErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { tablets } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { tablets: Record<string, unknown> };

    for (const code of tabletErrorCodes)
      expect(tablets[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
