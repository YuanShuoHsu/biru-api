import { readFileSync } from 'node:fs';

import { languagesEnum } from '../../db/schema/enums.js';

import { importErrorCodes } from './import-errors.js';

describe('importErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { imports } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { imports: Record<string, unknown> };

    expect(Object.keys(imports)).toEqual([...importErrorCodes]);
  });
});
