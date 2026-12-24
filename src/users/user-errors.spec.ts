import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { userErrorCodes } from './user-errors.js';

describe('userErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { users } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { users: Record<string, unknown> };

    for (const code of userErrorCodes)
      expect(users[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
