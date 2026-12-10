import { readFileSync } from 'node:fs';

import { STATUTORY_LEAVE_NAMES } from './statutory-leave-types.js';

describe('STATUTORY_LEAVE_NAMES', () => {
  it('matches the zh-TW statutory leave names used in csv exports', () => {
    const {
      reports: { statutoryLeaveKinds },
    } = JSON.parse(
      readFileSync(
        new URL('../i18n/zh-TW/common.json', import.meta.url),
        'utf8',
      ),
    ) as { reports: { statutoryLeaveKinds: Record<string, string> } };

    expect(statutoryLeaveKinds).toEqual(STATUTORY_LEAVE_NAMES);
  });
});
