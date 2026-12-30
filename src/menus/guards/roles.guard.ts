import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import { Request } from 'express';

import type { Auth } from '../../auth/index.js';
import { hasTwoFactorSession } from '../../auth/login-method.js';
import {
  isAuthorized,
  type PermissionRequest,
} from '../../auth/permissions.js';
import { accessForbiddenError } from '../../common/utils/access-forbidden-error.js';
import { organizationReadOnlyError } from '../../common/utils/organization-closure.js';
import { twoFactorRequiredError } from '../../common/utils/two-factor-required-error.js';
import {
  catalogItem,
  catalogItemComboGroup,
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../../db/schema/catalog.js';
import { ingredient, recipe, supplier } from '../../db/schema/inventory.js';
import { menu, menuItem, offer } from '../../db/schema/menus.js';
import { member, organization } from '../../db/schema/organizations.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';

import {
  ROLES_KEY,
  type OrganizationParam,
} from '../decorators/roles.decorator.js';

export type AuthRequest = Request & {
  params: Record<string, string>;
  memberRole?: string;
  organizationId?: string;
};

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// 停業後仍須結算薪資、辦理離職、處理售後退款與登記稅籍停業或註銷；復業會讓門市重新上架，不能拿來替代
const CLOSED_WRITABLE_RESOURCES = new Set([
  'attendanceRequest',
  'attendanceSetting',
  'employee',
  'invoice',
  'leaveBalance',
  'leaveCase',
  'leaveType',
  'order',
  'parentalChild',
  'parentalReturn',
  'payrollTerm',
  'payslip',
  'refund',
  'shift',
  'shiftType',
  'taxRegistration',
]);

// 停業後仍要收走機台裡剩下的現金並留下紀錄、結清供應商貨款，也要能撤銷平板，否則平板無法改綁別間門市
const CLOSED_WRITABLE_ACTIONS: Record<string, string[]> = {
  cashDevice: ['collection'],
  purchasing: ['settle'],
  tablet: ['delete'],
};

export const isClosedWritable = (request: PermissionRequest): boolean =>
  Object.entries(request).every(
    ([resource, actions]) =>
      CLOSED_WRITABLE_RESOURCES.has(resource) ||
      (Array.isArray(actions) &&
        actions.every((action) =>
          CLOSED_WRITABLE_ACTIONS[resource]?.includes(action),
        )),
  );

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private authService: AuthService<Auth>,
    @Inject(DRIZZLE) private db: DrizzleDB,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<{
      action?: PermissionRequest;
      organizationParam: OrganizationParam;
    }>(ROLES_KEY, [context.getHandler(), context.getClass()]);
    if (!requiredRoles || context.getType() !== 'http') return true;

    const request = context.switchToHttp().getRequest<AuthRequest>();
    const { headers, params } = request;
    const session = await this.authService.api.getSession({
      headers: fromNodeHeaders(headers),
    });
    const userId = session?.user.id;
    if (!userId) throw accessForbiddenError(context);

    const organizationId = await this.resolveOrganizationId(
      requiredRoles.organizationParam,
      params,
    );
    if (!organizationId) throw accessForbiddenError(context);

    request.organizationId = organizationId;

    if (
      !READ_METHODS.has(request.method) &&
      !isClosedWritable(requiredRoles.action ?? {})
    ) {
      const org = await this.db.query.organization.findFirst({
        where: eq(organization.id, organizationId),
        columns: { closedAt: true },
      });
      if (org?.closedAt) throw organizationReadOnlyError(context);
    }

    const role =
      session.user.role === 'admin'
        ? ('owner' as const)
        : (
            await this.db.query.member.findFirst({
              where: and(
                eq(member.organizationId, organizationId),
                eq(member.userId, userId),
              ),
              columns: { role: true },
            })
          )?.role;
    if (!role) throw accessForbiddenError(context);
    if (!hasTwoFactorSession(session)) throw twoFactorRequiredError(context);

    request.memberRole = role;

    if (requiredRoles.action && !isAuthorized(role, requiredRoles.action))
      throw accessForbiddenError(context);

    return true;
  }

  private async resolveOrganizationId(
    organizationParam: OrganizationParam,
    params: Record<string, string>,
  ): Promise<string | undefined> {
    switch (organizationParam) {
      case 'organizationId':
        return params.organizationId;

      case 'organizationSlug': {
        const row = await this.db.query.organization.findFirst({
          where: eq(organization.slug, params.organizationSlug),
          columns: { id: true },
        });

        return row?.id;
      }

      case 'menuId': {
        const row = await this.db.query.menu.findFirst({
          where: eq(menu.id, params.menuId),
          columns: { organizationId: true },
        });

        return row?.organizationId;
      }

      case 'menuItemId': {
        const row = await this.db.query.menuItem.findFirst({
          columns: {},
          where: eq(menuItem.id, params.menuItemId),
          with: { menu: { columns: { organizationId: true } } },
        });

        return row?.menu?.organizationId;
      }

      case 'offerId': {
        const row = await this.db.query.offer.findFirst({
          columns: {},
          where: eq(offer.id, params.offerId),
          with: {
            menuItem: {
              columns: {},
              with: { menu: { columns: { organizationId: true } } },
            },
          },
        });

        return row?.menuItem?.menu?.organizationId;
      }

      case 'catalogSectionId': {
        const row = await this.db.query.catalogSection.findFirst({
          where: eq(catalogSection.id, params.catalogSectionId),
          columns: { ownerOrganizationId: true },
        });

        return row?.ownerOrganizationId ?? undefined;
      }

      case 'catalogItemId': {
        const row = await this.db.query.catalogItem.findFirst({
          where: eq(catalogItem.id, params.catalogItemId),
          columns: { ownerOrganizationId: true },
        });

        return row?.ownerOrganizationId ?? undefined;
      }

      case 'catalogItemComboGroupId': {
        const row = await this.db.query.catalogItemComboGroup.findFirst({
          columns: {},
          where: eq(catalogItemComboGroup.id, params.catalogItemComboGroupId),
          with: { catalogItem: { columns: { ownerOrganizationId: true } } },
        });

        return row?.catalogItem?.ownerOrganizationId ?? undefined;
      }

      case 'catalogModifierGroupId': {
        const row = await this.db.query.catalogModifierGroup.findFirst({
          where: eq(catalogModifierGroup.id, params.catalogModifierGroupId),
          columns: { ownerOrganizationId: true },
        });

        return row?.ownerOrganizationId ?? undefined;
      }

      case 'catalogModifierId': {
        const row = await this.db.query.catalogModifier.findFirst({
          columns: {},
          where: eq(catalogModifier.id, params.catalogModifierId),
          with: {
            catalogModifierGroup: { columns: { ownerOrganizationId: true } },
          },
        });

        return row?.catalogModifierGroup?.ownerOrganizationId ?? undefined;
      }

      case 'ingredientId': {
        const row = await this.db.query.ingredient.findFirst({
          where: eq(ingredient.id, params.ingredientId),
          columns: { organizationId: true },
        });

        return row?.organizationId;
      }

      case 'supplierId': {
        const row = await this.db.query.supplier.findFirst({
          where: eq(supplier.id, params.supplierId),
          columns: { organizationId: true },
        });

        return row?.organizationId;
      }

      case 'recipeId': {
        const row = await this.db.query.recipe.findFirst({
          where: eq(recipe.id, params.recipeId),
          columns: { organizationId: true },
        });

        return row?.organizationId;
      }
    }
  }
}
