import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

import { memberBarcodeErrorCodes } from './member-barcode-errors.js';

describe('memberBarcodeErrorCodes', () => {
  it.each(languagesEnum.enumValues)('每個代碼在 %s 都有翻譯', (language) => {
    const { memberBarcodes } = JSON.parse(
      readFileSync(`src/i18n/${language}/common.json`, 'utf8'),
    ) as { memberBarcodes: Record<string, unknown> };

    for (const code of memberBarcodeErrorCodes)
      expect(memberBarcodes[code], code).toEqual(expect.stringMatching(/\S/));
  });
});
