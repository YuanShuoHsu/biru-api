import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { kitchenStationErrorCodes } from './kitchen-station-errors.js';

describe('kitchenStationErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { kitchenStations } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { kitchenStations: Record<string, unknown> };

    for (const code of kitchenStationErrorCodes)
      expect(kitchenStations[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
