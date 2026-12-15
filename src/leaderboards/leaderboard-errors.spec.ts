import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { leaderboardErrorCodes } from './leaderboard-errors.js';

const messagesOf = (language: string): Record<string, unknown> =>
  (
    JSON.parse(readFileSync(`src/i18n/${language}/common.json`, 'utf8')) as {
      leaderboards: Record<string, unknown>;
    }
  ).leaderboards;

describe('leaderboardErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const messages = messagesOf(language);

    for (const code of leaderboardErrorCodes)
      expect(messages[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
