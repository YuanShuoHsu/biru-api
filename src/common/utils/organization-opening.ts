import type { Organization } from '../../db/schema/organizations.js';
import { DAY_MS, platformDateString } from '../constants/timezone.js';

import type { SpecialOpeningHours } from './opening-hours.js';

type Opening = Pick<Organization, 'comingSoon' | 'openingDate'>;

export const isComingSoon = (
  { comingSoon, openingDate }: Opening,
  now: Date,
): boolean =>
  comingSoon && (!openingDate || platformDateString(now) < openingDate);

/** 開幕前視為整天公休，要排在特殊營業日前面才會優先套用 */
export const closedBeforeOpening = ({
  comingSoon,
  openingDate,
}: Opening): SpecialOpeningHours[] =>
  comingSoon
    ? [
        {
          openingHours: null,
          validFrom: '0001-01-01',
          validThrough: openingDate
            ? new Date(Date.parse(openingDate) - DAY_MS)
                .toISOString()
                .slice(0, 10)
            : '9999-12-31',
        },
      ]
    : [];
