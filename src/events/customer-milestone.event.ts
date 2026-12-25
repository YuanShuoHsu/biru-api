export const CUSTOMER_MILESTONE_EVENT = 'customer.milestone';

export type CustomerMilestoneNotice = {
  // null＝全品牌
  organizationId: string | null;
  serial: number;
} & (
  | { kind: 'reached'; orderId: string; sellerId: string }
  | { kind: 'approaching'; remaining: number }
  | { kind: 'revoked' }
);

export interface CustomerMilestoneEvent {
  notices: CustomerMilestoneNotice[];
}
