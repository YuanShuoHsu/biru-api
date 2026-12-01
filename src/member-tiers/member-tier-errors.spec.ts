import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { memberTierErrorCodes } from './member-tier-errors.js';

const messagesOf = (language: string): Record<string, unknown> =>
  (
    JSON.parse(readFileSync(`src/i18n/${language}/common.json`, 'utf8')) as {
      memberTiers: Record<string, unknown>;
    }
  ).memberTiers;

describe('memberTierErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const messages = messagesOf(language);

    for (const code of memberTierErrorCodes)
      expect(messages[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
