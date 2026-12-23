import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { prepaidPlanErrorCodes } from './prepaid-plan-errors.js';

describe('prepaidPlanErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { prepaidPlans } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { prepaidPlans: Record<string, unknown> };

    for (const code of prepaidPlanErrorCodes)
      expect(prepaidPlans[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
