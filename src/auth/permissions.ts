import { createAccessControl } from 'better-auth/plugins/access';
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from 'better-auth/plugins/organization/access';

const statement = {
  ...defaultStatements,
  announcement: ['create', 'read', 'update', 'delete'],
  attendanceRequest: ['read', 'update'],
  attendanceSetting: ['read', 'update'],
  auditLog: ['read'],
  cashDevice: ['create', 'read', 'update', 'delete', 'refill', 'collection'],
  coupon: ['create', 'read'],
  customerReport: ['read'],
  customerReward: ['read', 'update'],
  diningTable: ['create', 'read', 'update', 'delete'],
  employee: ['create', 'read', 'update', 'delete'],
  equipment: ['create', 'read', 'update', 'delete', 'maintain'],
  handoverNote: ['delete'],
  inventory: ['create', 'update', 'delete', 'read'],
  inventoryTransaction: ['create', 'read'],
  invoice: ['void'],
  itemAvailability: ['update'],
  leaveBalance: ['create', 'update', 'delete', 'read'],
  leaveCase: ['create', 'update', 'delete', 'read'],
  leaveType: ['create', 'update', 'delete'],
  menu: ['create', 'update', 'delete', 'read'],
  operatingCost: ['create', 'update', 'delete', 'read'],
  order: ['read', 'update', 'export'],
  parentalChild: ['create', 'read', 'update', 'delete'],
  parentalReturn: ['read', 'update'],
  payrollTerm: ['create', 'update', 'read'],
  paymentRefund: ['confirm'],
  payslip: ['create', 'update', 'read'],
  promotion: ['read'],
  purchasing: ['create', 'update', 'delete', 'read', 'settle'],
  refund: ['create'],
  reservation: ['read', 'update'],
  revenue: ['read'],
  review: ['read', 'reply'],
  shift: ['create', 'update', 'read'],
  shiftType: ['create', 'update', 'delete'],
  tablet: ['create', 'read', 'delete'],
  taxRegistration: ['read', 'update'],
  waitlist: ['read', 'update'],
  waitlistSetting: ['read'],
} as const;

export const ac = createAccessControl(statement);

export const owner = ac.newRole({
  ...ownerAc.statements,
  announcement: ['create', 'read', 'update', 'delete'],
  attendanceRequest: ['read', 'update'],
  attendanceSetting: ['read', 'update'],
  auditLog: ['read'],
  cashDevice: ['create', 'read', 'update', 'delete', 'refill', 'collection'],
  coupon: ['create', 'read'],
  customerReport: ['read'],
  customerReward: ['read', 'update'],
  diningTable: ['create', 'read', 'update', 'delete'],
  employee: ['create', 'read', 'update', 'delete'],
  equipment: ['create', 'read', 'update', 'delete', 'maintain'],
  handoverNote: ['delete'],
  inventory: ['create', 'update', 'delete', 'read'],
  inventoryTransaction: ['create', 'read'],
  invoice: ['void'],
  itemAvailability: ['update'],
  leaveBalance: ['create', 'update', 'delete', 'read'],
  leaveCase: ['create', 'update', 'delete', 'read'],
  leaveType: ['create', 'update', 'delete'],
  menu: ['create', 'update', 'delete', 'read'],
  operatingCost: ['create', 'update', 'delete', 'read'],
  order: ['read', 'update', 'export'],
  parentalChild: ['create', 'read', 'update', 'delete'],
  parentalReturn: ['read', 'update'],
  payrollTerm: ['create', 'update', 'read'],
  paymentRefund: ['confirm'],
  payslip: ['create', 'update', 'read'],
  promotion: ['read'],
  purchasing: ['create', 'update', 'delete', 'read', 'settle'],
  refund: ['create'],
  reservation: ['read', 'update'],
  revenue: ['read'],
  review: ['read', 'reply'],
  shift: ['create', 'update', 'read'],
  shiftType: ['create', 'update', 'delete'],
  tablet: ['create', 'read', 'delete'],
  taxRegistration: ['read', 'update'],
  waitlist: ['read', 'update'],
  waitlistSetting: ['read'],
});

export const admin = ac.newRole({
  ...adminAc.statements,
  announcement: ['create', 'read', 'update', 'delete'],
  attendanceRequest: ['read', 'update'],
  auditLog: ['read'],
  cashDevice: ['create', 'read', 'update', 'delete', 'refill', 'collection'],
  coupon: ['create', 'read'],
  diningTable: ['create', 'read', 'update', 'delete'],
  employee: ['create', 'read', 'update', 'delete'],
  equipment: ['create', 'read', 'update', 'delete', 'maintain'],
  handoverNote: ['delete'],
  inventory: ['create', 'update', 'delete', 'read'],
  inventoryTransaction: ['create', 'read'],
  invoice: ['void'],
  itemAvailability: ['update'],
  leaveBalance: ['create', 'update', 'delete', 'read'],
  leaveCase: ['create', 'update', 'delete', 'read'],
  menu: ['create', 'update', 'delete', 'read'],
  order: ['read', 'update', 'export'],
  parentalChild: ['create', 'read', 'update', 'delete'],
  parentalReturn: ['read', 'update'],
  promotion: ['read'],
  purchasing: ['create', 'update', 'delete', 'read', 'settle'],
  refund: ['create'],
  reservation: ['read', 'update'],
  revenue: ['read'],
  review: ['read', 'reply'],
  shift: ['create', 'update', 'read'],
  shiftType: ['create', 'update', 'delete'],
  waitlist: ['read', 'update'],
  waitlistSetting: ['read'],
});

export const member = ac.newRole({
  ...memberAc.statements,
  cashDevice: ['read', 'refill', 'collection'],
  coupon: ['read'],
  equipment: ['read', 'maintain'],
  inventory: ['read'],
  inventoryTransaction: ['create', 'read'],
  invoice: ['void'],
  itemAvailability: ['update'],
  menu: ['read'],
  order: ['read', 'update'],
  promotion: ['read'],
  refund: ['create'],
  reservation: ['read', 'update'],
  review: ['read'],
  waitlist: ['read', 'update'],
});

export type PermissionRequest = Record<
  string,
  string[] | { actions: string[]; connector: 'AND' | 'OR' }
>;

export const isAuthorized = (
  role: string,
  action: PermissionRequest,
): boolean => {
  switch (role) {
    case 'owner':
      return owner.authorize(action).success;
    case 'admin':
      return admin.authorize(action).success;
    case 'member':
      return member.authorize(action).success;
    default:
      return false;
  }
};
