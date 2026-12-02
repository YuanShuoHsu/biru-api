import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { equipmentErrorCodes } from './equipment-errors.js';

describe('equipmentErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { equipment } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { equipment: Record<string, unknown> };

    for (const code of equipmentErrorCodes)
      expect(equipment[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
