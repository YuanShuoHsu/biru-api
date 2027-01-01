import type { Organization } from '../db/schema/organizations.js';
import type { OrderMode } from '../db/schema/orders.js';

import { badRequestError } from './order-errors.js';

type DriveThruSetting = Pick<Organization, 'driveThruEnabled'>;

export const isDriveThruUnavailable = (
  { driveThruEnabled }: DriveThruSetting,
  mode: OrderMode,
): boolean => mode === 'driveThru' && !driveThruEnabled;

export const assertDriveThruAvailable = (
  org: DriveThruSetting,
  mode: OrderMode,
): void => {
  if (isDriveThruUnavailable(org, mode))
    throw badRequestError('driveThruUnavailable');
};
