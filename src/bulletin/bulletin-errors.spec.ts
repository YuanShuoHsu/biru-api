import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { bulletinErrorCodes } from './bulletin-errors.js';

describe('bulletinErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { bulletin } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { bulletin: Record<string, unknown> };

    for (const code of bulletinErrorCodes)
      expect(bulletin[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
