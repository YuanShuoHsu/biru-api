import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { diningTableErrorCodes } from './dining-table-errors.js';

describe('diningTableErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { diningTables } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { diningTables: Record<string, unknown> };

    for (const code of diningTableErrorCodes)
      expect(diningTables[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
