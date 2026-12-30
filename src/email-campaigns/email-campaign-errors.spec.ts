import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { emailCampaignErrorCodes } from './email-campaign-errors.js';

describe('emailCampaignErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { emailCampaigns } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { emailCampaigns: Record<string, unknown> };

    for (const code of emailCampaignErrorCodes)
      expect(emailCampaigns[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
