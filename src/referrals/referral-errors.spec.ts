import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { referralErrorCodes } from './referral-errors.js';

describe('referralErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { referrals } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { referrals: Record<string, unknown> };

    for (const code of referralErrorCodes)
      expect(referrals[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
