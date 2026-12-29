import { and, eq, isNotNull, or } from 'drizzle-orm';

import { DAY_MS } from '../common/constants/timezone.js';
import { assertOrganizationServing } from '../common/utils/organization-closure.js';
import { isComingSoon } from '../common/utils/organization-opening.js';
import { openingCalendar } from '../common/utils/opening-hours.js';
import { findSpecialHours } from '../common/utils/organizations.js';
import { member, type Organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import { badRequestError } from './order-errors.js';

const isStoreStaff = async (
  db: Pick<DrizzleDB, 'select'>,
  organizationId: string,
  userId: string,
): Promise<boolean> => {
  const [found] = await db
    .select({ id: user.id })
    .from(user)
    .leftJoin(
      member,
      and(
        eq(member.userId, user.id),
        eq(member.organizationId, organizationId),
      ),
    )
    .where(
      and(
        eq(user.id, userId),
        or(eq(user.role, 'admin'), isNotNull(member.id)),
      ),
    )
    .limit(1);
  return !!found;
};

type OrderableOrganization = Pick<
  Organization,
  'closedAt' | 'comingSoon' | 'id' | 'openingDate'
>;

interface Orderer {
  isTablet?: boolean;
  userId: string | null;
}

// 尚未開幕時只有本店店員與本店綁定的平板能點餐
export const canPlaceTrialOrder = async (
  db: Pick<DrizzleDB, 'select'>,
  org: OrderableOrganization,
  { isTablet = false, userId }: Orderer,
): Promise<boolean> => {
  if (org.closedAt || !isComingSoon(org, new Date())) return false;

  return isTablet || (!!userId && (await isStoreStaff(db, org.id, userId)));
};

export const assertCanOrder = async (
  db: Pick<DrizzleDB, 'select'>,
  org: OrderableOrganization,
  orderer: Orderer,
): Promise<{ isTrial: boolean }> => {
  const isTrial = await canPlaceTrialOrder(db, org, orderer);
  if (!isTrial) assertOrganizationServing(org);

  return { isTrial };
};

// 店內 QR code 拍下來就能在店外使用，營業時間外只收本店店員與平板送出的訂單
export const assertOpenForInStoreOrder = async (
  db: Pick<DrizzleDB, 'query' | 'select'>,
  org: Pick<Organization, 'id' | 'openingHours'>,
  { isTablet = false, userId }: Orderer,
): Promise<void> => {
  const now = new Date();
  const specialHours = await findSpecialHours(
    db,
    org.id,
    new Date(now.getTime() - DAY_MS),
    now,
  );
  if (
    openingCalendar(org.openingHours, specialHours).isOpenAt(now) ||
    isTablet ||
    (!!userId && (await isStoreStaff(db, org.id, userId)))
  )
    return;

  throw badRequestError('outsideOpeningHours');
};
