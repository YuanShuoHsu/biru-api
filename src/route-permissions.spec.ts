import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants.js';

import { globSync } from 'node:fs';
import { resolve } from 'node:path';

import { isAuthorized, type PermissionRequest } from './auth/permissions.js';
import { AdminGuard } from './common/guards/admin.guard.js';
import {
  type OrganizationParam,
  ROLES_KEY,
} from './menus/decorators/roles.decorator.js';
import { TabletDeviceGuard } from './tablets/tablet-device.guard.js';

const PUBLIC = [
  'ALL /printers/cloudprnt',
  'GET /banners/active',
  'POST /delivery-platforms/foodpanda/order/:remoteId',
  'PUT /delivery-platforms/foodpanda/remoteId/:remoteId/remoteOrder/:remoteOrderId/posOrderStatus',
  'POST /delivery-platforms/uber-eats/webhooks',
  'GET /donate-codes',
  'POST /ecpay',
  'GET /ecpay/back/:merchantTradeNo',
  'POST /ecpay/check-barcode',
  'POST /ecpay/embedded/payment',
  'POST /ecpay/embedded/result',
  'POST /ecpay/embedded/return',
  'POST /ecpay/embedded/token',
  'POST /ecpay/result',
  'POST /ecpay/return',
  'POST /ecpay/ticket/refund',
  'POST /ecpay/ticket/status',
  'GET /email-subscriptions/unsubscribe',
  'POST /email-subscriptions/unsubscribe',
  'GET /gcis/:businessNo',
  'GET /health',
  'GET /leaderboards',
  'GET /leaderboards/milestones',
  'GET /organizations',
  'GET /organizations/:organizationId/order-menu',
  'GET /organizations/:organizationSlug/coupons/available',
  'GET /organizations/:organizationSlug/coupons/claimable',
  'POST /organizations/:organizationSlug/coupons/new-customer-suggestion',
  'POST /organizations/:organizationSlug/coupons/validate',
  'GET /organizations/:organizationSlug/order-qr',
  'GET /organizations/:organizationSlug/order-qr-sessions/current',
  'POST /organizations/:organizationSlug/orders',
  'GET /organizations/:organizationSlug/orders/:orderId',
  'POST /organizations/:organizationSlug/orders/:orderId/cancellation',
  'GET /organizations/:organizationSlug/orders/:orderId/review',
  'PUT /organizations/:organizationSlug/orders/:orderId/review',
  'GET /organizations/:organizationSlug/orders/board',
  'POST /organizations/:organizationSlug/orders/expected-points',
  'GET /organizations/:organizationSlug/orders/payment-methods',
  'GET /organizations/:organizationSlug/orders/prep-estimate',
  'POST /organizations/:organizationSlug/orders/quote',
  'GET /organizations/:organizationSlug/orders/trial-access',
  'GET /organizations/:organizationSlug/prepaid-plans',
  'GET /organizations/:organizationSlug/reservations/availability',
  'GET /organizations/:organizationSlug/reservations/dates',
  'GET /organizations/:organizationSlug/reservations/table',
  'POST /organizations/:organizationSlug/reservations/table/check-in',
  'GET /organizations/:organizationSlug/service-calls/table',
  'POST /organizations/:organizationSlug/service-calls/table',
  'POST /organizations/:organizationSlug/shared-carts',
  'GET /organizations/:organizationSlug/shared-carts/current',
  'DELETE /organizations/:organizationSlug/shared-carts/current/checkout',
  'POST /organizations/:organizationSlug/shared-carts/current/checkout',
  'POST /organizations/:organizationSlug/shared-carts/current/items',
  'DELETE /organizations/:organizationSlug/shared-carts/current/items/:itemId',
  'PUT /organizations/:organizationSlug/shared-carts/current/items/:itemId',
  'DELETE /organizations/:organizationSlug/shared-carts/current/me',
  'PATCH /organizations/:organizationSlug/shared-carts/current/me',
  'DELETE /organizations/:organizationSlug/shared-carts/current/participants/:participantId',
  'DELETE /organizations/:organizationSlug/shared-carts/current/request',
  'DELETE /organizations/:organizationSlug/shared-carts/current/requests/:participantId',
  'POST /organizations/:organizationSlug/shared-carts/current/requests/:participantId/approve',
  'POST /organizations/:organizationSlug/shared-carts/join',
  'GET /organizations/:organizationSlug/waitlist',
  'GET /organizations/:organizationSlug/waitlist/qr',
  'GET /organizations/:organizationSlug/waitlist/qr-session',
  'POST /organizations/:organizationSlug/waitlist/tickets',
  'GET /organizations/:organizationSlug/waitlist/tickets/:ticketId',
  'POST /organizations/:organizationSlug/waitlist/tickets/:ticketId/cancel',
  'POST /organizations/:organizationSlug/waitlist/tickets/:ticketId/confirm',
  'POST /organizations/:organizationSlug/waitlist/tickets/rejoin',
  'POST /organizations/:organizationSlug/waitlist/tickets/seat',
  'GET /organizations/:slug',
  'GET /organizations/:slug/team',
  'GET /partner-codes/:code',
  'POST /partner-codes/:code/clicks',
  'GET /partner-results/:token',
  'GET /point-settings/public',
  'POST /printers/server-direct-print',
  'DELETE /push/subscriptions',
  'POST /push/subscriptions',
  'POST /quant/agent/connect',
  'GET /quant/agent/connect/:id',
  'GET /quant/agent/requests',
  'POST /quant/agent/requests/:id',
  'POST /quant/webhooks/:botId',
  'GET /referrals',
  'GET /referrals/:code',
  'GET /store-photos/active',
  'POST /tablet-pairings',
  'POST /tablet-pairings/:pairingId/poll',
];

const SIGNED_IN = [
  'DELETE /organizations',
  'GET /organizations/:organizationSlug/coupons/mine',
  'POST /organizations/:organizationSlug/prepaid-plans/:prepaidPlanId/orders',
  'POST /organizations/:organizationSlug/reservations',
  'GET /organizations/:organizationSlug/reservations/:reservationId',
  'PATCH /organizations/:organizationSlug/reservations/:reservationId',
  'POST /organizations/:organizationSlug/reservations/:reservationId/cancel',
  'POST /organizations/:organizationSlug/reservations/:reservationId/keep',
  'POST /partner-codes/:code/claim',
  'GET /users/me/checkout-defaults',
  'GET /users/me/coupons',
  'POST /users/me/coupons/:couponId/claim',
  'GET /users/me/coupons/claimable',
  'GET /users/me/customer-serials',
  'GET /users/me/frequent-items',
  'POST /users/me/game-runs',
  'PATCH /users/me/game-runs/:gameRunId',
  'POST /users/me/image',
  'GET /users/me/leaderboard-profile',
  'PATCH /users/me/leaderboard-profile',
  'GET /users/me/leaderboards',
  'GET /users/me/link-providers',
  'GET /users/me/member-barcode',
  'GET /users/me/member-barcode/:nonce',
  'POST /users/me/member-barcode/reset',
  'GET /users/me/member-tier',
  'GET /users/me/orders',
  'GET /users/me/organization-stats',
  'GET /users/me/organizations',
  'GET /users/me/points',
  'POST /users/me/points/redeem',
  'GET /users/me/prepaid-purchases',
  'GET /users/me/purchased-today',
  'GET /users/me/purchased-today/modifiers',
  'GET /users/me/referral',
  'POST /users/me/referral',
  'GET /users/me/reservations',
  'GET /users/me/tablet-approvals/:token',
  'POST /users/me/tablet-approvals/:token',
];

const TABLET = [
  'GET /organizations/:organizationSlug/waitlist/tickets/called',
  'GET /organizations/:organizationSlug/waitlist/tickets/no-show',
  'GET /tablets/current',
  'POST /tablets/current/member-approvals',
  'GET /tablets/current/member-approvals/:approvalId',
  'POST /tablets/current/member-barcode-redemptions',
  'GET /tablets/current/member-grants/:grantId/benefits',
  'POST /tablets/current/member-grants/:grantId/point-redemptions',
];

// 任何成員都能呼叫；可操作的範圍由 service 依本人或角色檢查
const ANY_MEMBER = [
  'DELETE /organizations/:organizationId/invitations',
  'DELETE /organizations/:organizationId/members',
  'POST /organizations/:organizationId/members/:memberId/confirm-owner',
  'GET /organizations/:organizationId/platform-admin-members',
  'DELETE /organizations/:organizationId/teams',
  'DELETE /organizations/:organizationId/teams/:teamId/members',
  'POST /organizations/:organizationSlug/announcements/:announcementId/read',
  'GET /organizations/:organizationSlug/announcements/mine',
  'GET /organizations/:organizationSlug/attendance/context',
  'GET /organizations/:organizationSlug/attendance/leave-types',
  'GET /organizations/:organizationSlug/attendance/leaves/estimate',
  'GET /organizations/:organizationSlug/attendance/me/annual-leave-notices',
  'GET /organizations/:organizationSlug/attendance/me/availability',
  'PUT /organizations/:organizationSlug/attendance/me/availability',
  'GET /organizations/:organizationSlug/attendance/me/children',
  'GET /organizations/:organizationSlug/attendance/me/leave-balances',
  'GET /organizations/:organizationSlug/attendance/me/leave-cases',
  'PUT /organizations/:organizationSlug/attendance/me/meal-signature',
  'GET /organizations/:organizationSlug/attendance/me/open-shifts',
  'GET /organizations/:organizationSlug/attendance/me/requests',
  'GET /organizations/:organizationSlug/attendance/me/return-requests',
  'GET /organizations/:organizationSlug/attendance/me/shifts',
  'GET /organizations/:organizationSlug/attendance/me/shifts/punchable',
  'GET /organizations/:organizationSlug/attendance/me/staff-benefits',
  'GET /organizations/:organizationSlug/attendance/me/swap-candidates',
  'POST /organizations/:organizationSlug/attendance/open-shifts/:id/claims',
  'POST /organizations/:organizationSlug/attendance/punch',
  'POST /organizations/:organizationSlug/attendance/requests',
  'POST /organizations/:organizationSlug/attendance/requests/:id/return',
  'PATCH /organizations/:organizationSlug/attendance/requests/:id/revocation',
  'PATCH /organizations/:organizationSlug/attendance/requests/:id/withdraw',
  'PATCH /organizations/:organizationSlug/attendance/return-requests/:id/withdraw',
  'GET /organizations/:organizationSlug/attendance/review-counts',
  'POST /organizations/:organizationSlug/attendance/shift-releases',
  'POST /organizations/:organizationSlug/attendance/shift-swaps',
  'PATCH /organizations/:organizationSlug/attendance/shift-swaps/:id/counterpart',
  'GET /organizations/:organizationSlug/business-day',
  'GET /organizations/:organizationSlug/checklists/runs',
  'GET /organizations/:organizationSlug/checklists/runs/export.csv',
  'GET /organizations/:organizationSlug/checklists/templates',
  'GET /organizations/:organizationSlug/checklists/today',
  'PUT /organizations/:organizationSlug/checklists/today/:templateId/items/:itemId',
  'GET /organizations/:organizationSlug/deleted-records',
  'GET /organizations/:organizationSlug/deleted-records/permission',
  'POST /organizations/:organizationSlug/deleted-records/restore',
  'GET /organizations/:organizationSlug/handbook',
  'POST /organizations/:organizationSlug/handbook/read',
  'GET /organizations/:organizationSlug/handover-notes',
  'POST /organizations/:organizationSlug/handover-notes',
  'DELETE /organizations/:organizationSlug/handover-notes/:handoverNoteId',
  'PATCH /organizations/:organizationSlug/handover-notes/:handoverNoteId',
  'PATCH /organizations/:organizationSlug/members/:memberId/showcase',
  'GET /organizations/:organizationSlug/payroll/me/statements',
  'GET /organizations/:organizationSlug/payroll/me/withholding-certificates',
  'POST /organizations/:organizationSlug/payroll/me/withholding-certificates/:year/request',
  'GET /organizations/:organizationSlug/special-hours/affected',
  'POST /organizations/:organizationSlug/special-hours/affected/process',
];

const LOWEST_ROLE: Record<string, 'member' | 'admin' | 'owner'> = {
  'GET /organizations/:organizationSlug/announcements': 'admin',
  'POST /organizations/:organizationSlug/announcements': 'admin',
  'DELETE /organizations/:organizationSlug/announcements/:announcementId':
    'admin',
  'PATCH /organizations/:organizationSlug/announcements/:announcementId':
    'admin',
  'GET /organizations/:organizationSlug/announcements/:announcementId/readers':
    'admin',
  'GET /organizations/:organizationSlug/cash-devices': 'member',
  'POST /organizations/:organizationSlug/cash-devices': 'admin',
  'DELETE /organizations/:organizationSlug/cash-devices/:cashDeviceId': 'admin',
  'GET /organizations/:organizationSlug/cash-devices/:cashDeviceId': 'member',
  'PATCH /organizations/:organizationSlug/cash-devices/:cashDeviceId': 'admin',
  'POST /organizations/:organizationSlug/cash-devices/:cashDeviceId/collections':
    'member',
  'GET /organizations/:organizationSlug/cash-devices/:cashDeviceId/events':
    'member',
  'POST /organizations/:organizationSlug/cash-devices/:cashDeviceId/refills':
    'member',
  'GET /organizations/:organizationSlug/coupons': 'member',
  'POST /organizations/:organizationSlug/coupons/:couponId/grant': 'admin',
  'GET /organizations/:organizationSlug/customer-rewards': 'owner',
  'PUT /organizations/:organizationSlug/customer-rewards': 'owner',
  'POST /organizations/:organizationSlug/ecpay/unmatched-payments/:merchantTradeNo/refunded':
    'owner',
  'GET /organizations/:organizationSlug/operating-costs': 'owner',
  'POST /organizations/:organizationSlug/operating-costs': 'owner',
  'DELETE /organizations/:organizationSlug/operating-costs/:operatingCostId':
    'owner',
  'GET /organizations/:organizationSlug/operating-costs/:operatingCostId':
    'owner',
  'PATCH /organizations/:organizationSlug/operating-costs/:operatingCostId':
    'owner',
  'POST /organizations/:organizationSlug/orders/:orderId/invoice': 'member',
  'PATCH /organizations/:organizationSlug/orders/:orderId/invoice/print':
    'member',
  'POST /organizations/:organizationSlug/orders/:orderId/invoice/print':
    'member',
  'POST /organizations/:organizationSlug/orders/:orderId/invoice/print-jobs/:jobId/cancellation':
    'member',
  'POST /organizations/:organizationSlug/orders/:orderId/invoice/print-jobs/:jobId/confirmation':
    'member',
  'POST /organizations/:organizationSlug/orders/:orderId/invoice/print-jobs/:jobId/resolution':
    'member',
  'GET /organizations/:organizationSlug/orders/:orderId/invoice/verification':
    'member',
  'POST /organizations/:organizationSlug/orders/:orderId/invoice/void':
    'member',
  'GET /organizations/:organizationSlug/orders/:orderId/invoice/voided':
    'member',
  'POST /organizations/:organizationSlug/orders/:orderId/prepaid-refunds':
    'member',
  'GET /organizations/:organizationSlug/orders/:orderId/prepaid-refunds/preview':
    'member',
  'GET /organizations/:organizationSlug/orders/:orderId/refunds': 'member',
  'POST /organizations/:organizationSlug/orders/:orderId/refunds': 'member',
  'POST /organizations/:organizationSlug/orders/:orderId/refunds/preview':
    'member',
  'DELETE /organizations/:organizationSlug/payroll/earning-types': 'owner',
  'GET /organizations/:organizationSlug/payroll/earning-types': 'owner',
  'POST /organizations/:organizationSlug/payroll/earning-types': 'owner',
  'DELETE /organizations/:organizationSlug/payroll/earning-types/:id': 'owner',
  'PATCH /organizations/:organizationSlug/payroll/earning-types/:id': 'owner',
  'GET /organizations/:organizationSlug/payroll/earnings': 'owner',
  'GET /organizations/:organizationSlug/payroll/employer-health-supplement':
    'owner',
  'GET /organizations/:organizationSlug/payroll/statements': 'owner',
  'POST /organizations/:organizationSlug/payroll/statements': 'owner',
  'PATCH /organizations/:organizationSlug/payroll/statements/:id/publish':
    'owner',
  'PATCH /organizations/:organizationSlug/payroll/statements/:id/review':
    'owner',
  'POST /organizations/:organizationSlug/payroll/statements/batch': 'owner',
  'GET /organizations/:organizationSlug/payroll/statements/export.csv': 'owner',
  'PATCH /organizations/:organizationSlug/payroll/statements/publish': 'owner',
  'PATCH /organizations/:organizationSlug/payroll/statements/review': 'owner',
  'PUT /organizations/:organizationSlug/payroll/tax-identities/:employeeId':
    'owner',
  'GET /organizations/:organizationSlug/payroll/terms': 'owner',
  'PUT /organizations/:organizationSlug/payroll/terms': 'owner',
  'GET /organizations/:organizationSlug/payroll/withholding-certificates':
    'owner',
  'GET /organizations/:organizationSlug/payroll/withholding-file': 'owner',
  'GET /organizations/:organizationSlug/payroll/withholding-file/non-resident':
    'owner',
  'PUT /organizations/:organizationSlug/payroll/withholding-unit': 'owner',
  'GET /organizations/:organizationSlug/point-transactions': 'admin',
  'GET /organizations/:organizationSlug/point-transactions/adjustment-limit':
    'admin',
  'POST /organizations/:organizationSlug/point-transactions/adjustments':
    'admin',
  'GET /organizations/:organizationSlug/reports/break-even': 'owner',
  'GET /organizations/:organizationSlug/reports/break-even/export.csv': 'owner',
  'GET /organizations/:organizationSlug/reports/customers': 'owner',
  'GET /organizations/:organizationSlug/reports/customers/export.csv': 'owner',
  'GET /organizations/:organizationSlug/reports/inventory': 'member',
  'GET /organizations/:organizationSlug/reports/inventory/export.csv': 'member',
  'GET /organizations/:organizationSlug/reports/invoices': 'owner',
  'GET /organizations/:organizationSlug/reports/invoices/export.csv': 'owner',
  'GET /organizations/:organizationSlug/reports/menu-engineering': 'owner',
  'GET /organizations/:organizationSlug/reports/menu-engineering/export.csv':
    'owner',
  'GET /organizations/:organizationSlug/reports/personnel': 'owner',
  'GET /organizations/:organizationSlug/reports/personnel/export.csv': 'owner',
  'GET /organizations/:organizationSlug/reports/sales': 'admin',
  'GET /organizations/:organizationSlug/reports/sales/export.csv': 'admin',
  'GET /organizations/:organizationSlug/reports/staff-meals': 'owner',
  'GET /organizations/:organizationSlug/reports/staff-meals/export.csv':
    'owner',
  'GET /organizations/:organizationSlug/reports/staff-meals/pdf': 'owner',
  'GET /organizations/:organizationSlug/reports/store-sales': 'admin',
  'GET /organizations/:organizationSlug/reports/store-sales/export.csv':
    'admin',
  'GET /organizations/:organizationSlug/tablets': 'owner',
  'POST /organizations/:organizationSlug/tablets': 'owner',
  'DELETE /organizations/:organizationSlug/tablets/:tabletId': 'owner',
};

const READ_ONLY_WRITES = [
  'POST /organizations/:organizationSlug/manual-print-jobs',
  'POST /organizations/:organizationSlug/orders/:orderId/refunds/preview',
];

interface Route {
  guards: unknown[];
  isPublic: boolean;
  key: string;
  required?: {
    action?: PermissionRequest;
    organizationParam: OrganizationParam;
  };
}

type Constructor = { prototype: Record<string, object> };

const metadata = <T>(key: string, target: object) =>
  Reflect.getMetadata(key, target) as T | undefined;

const routesOf = (controller: Constructor): Route[] =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => controller.prototype[name])
    .filter((handler) => metadata(METHOD_METADATA, handler) !== undefined)
    .flatMap((handler) => {
      const method = RequestMethod[metadata<number>(METHOD_METADATA, handler)!];
      const override = <T>(key: string) =>
        metadata<T>(key, handler) ?? metadata<T>(key, controller);
      const paths = (target: object) =>
        [metadata<string | string[]>(PATH_METADATA, target) ?? ''].flat();

      return paths(controller).flatMap((prefix) =>
        paths(handler).map((path) => ({
          guards: [
            ...(metadata<unknown[]>(GUARDS_METADATA, controller) ?? []),
            ...(metadata<unknown[]>(GUARDS_METADATA, handler) ?? []),
          ],
          // @thallesp/nestjs-better-auth 的 @AllowAnonymous
          isPublic: !!override<boolean>('PUBLIC'),
          key: `${method} /${[prefix, path]
            .flatMap((part) => part.split('/'))
            .filter(Boolean)
            .join('/')}`,
          required: override<Route['required']>(ROLES_KEY),
        })),
      );
    });

const lowestRole = (action: PermissionRequest) =>
  (['member', 'admin', 'owner'] as const).find((role) =>
    isAuthorized(role, action),
  );

const actionsOf = (action: PermissionRequest) =>
  Object.values(action).flatMap((actions) =>
    Array.isArray(actions) ? actions : actions.actions,
  );

const keysOf = (routes: Route[]) => routes.map(({ key }) => key).sort();

describe('所有 API 端點的權限', () => {
  let routes: Route[];
  const guardedBy = (guard: unknown) => (route: Route) =>
    route.guards.includes(guard);
  const unrestricted = () =>
    routes.filter(
      (route) =>
        !route.required &&
        !guardedBy(AdminGuard)(route) &&
        !guardedBy(TabletDeviceGuard)(route),
    );

  beforeAll(async () => {
    const modules = await Promise.all(
      globSync('**/*.controller.ts', { cwd: import.meta.dirname }).map(
        (file) =>
          import(resolve(import.meta.dirname, file)) as Promise<
            Record<string, unknown>
          >,
      ),
    );
    routes = modules
      .flatMap((module) => Object.values(module))
      .filter(
        (exported): exported is Constructor =>
          typeof exported === 'function' &&
          metadata(PATH_METADATA, exported) !== undefined,
      )
      .flatMap(routesOf);
  }, 60_000);

  it('不必登入就能呼叫的只有列出的端點', () => {
    expect(keysOf(unrestricted().filter(({ isPublic }) => isPublic))).toEqual(
      [...PUBLIC].sort(),
    );
  });

  it('登入即可、不限門市成員或平台管理員的只有列出的端點', () => {
    expect(keysOf(unrestricted().filter(({ isPublic }) => !isPublic))).toEqual(
      [...SIGNED_IN].sort(),
    );
  });

  it('由門市平板憑證呼叫的只有列出的端點', () => {
    expect(keysOf(routes.filter(guardedBy(TabletDeviceGuard)))).toEqual(
      [...TABLET].sort(),
    );
  });

  it('不限角色、任何門市成員都能呼叫的只有列出的端點', () => {
    expect(
      keysOf(
        routes.filter(
          (route) =>
            route.required &&
            !route.required.action &&
            !guardedBy(AdminGuard)(route),
        ),
      ),
    ).toEqual([...ANY_MEMBER].sort());
  });

  it('以門市為範圍的端點，路徑都帶有用來判斷門市的參數', () => {
    expect(
      routes
        .filter(
          ({ key, required }) =>
            required &&
            !key.split('/').includes(`:${required.organizationParam}`),
        )
        .map(({ key }) => key),
    ).toEqual([]);
  });

  it('要求的權限至少店主有，沒有打錯而讓所有人都被擋下的', () => {
    expect(
      routes
        .filter(
          ({ required }) => required?.action && !lowestRole(required.action),
        )
        .map(({ key }) => key),
    ).toEqual([]);
  });

  it('會寫入的端點不能只要求讀取權限', () => {
    expect(
      keysOf(
        routes.filter(
          ({ key, required }) =>
            !key.startsWith('GET ') &&
            required?.action &&
            actionsOf(required.action).every((action) => action === 'read'),
        ),
      ),
    ).toEqual([...READ_ONLY_WRITES].sort());
  });

  it.each(Object.entries(LOWEST_ROLE))('%s 最低要 %s', (key, role) => {
    const matched = routes.filter((route) => route.key === key);

    expect(
      matched.map(({ required }) => lowestRole(required!.action!)),
    ).toEqual([role]);
  });
});
