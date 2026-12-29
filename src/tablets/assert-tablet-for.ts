import type { TabletPurpose } from '../db/schema/tablets.js';

import { tabletPurposeNotAllowedError } from './tablet-errors.js';
import type { PairedTablet } from './tablets.service.js';

export const assertTabletFor = (
  tablet: Pick<PairedTablet, 'organizationId' | 'purpose'>,
  organizationId: string,
  purpose?: TabletPurpose,
) => {
  if (
    tablet.organizationId !== organizationId ||
    (purpose && tablet.purpose !== purpose)
  )
    throw tabletPurposeNotAllowedError();
};
