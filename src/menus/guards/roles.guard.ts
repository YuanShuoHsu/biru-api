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
  catalogModifier,
  catalogModifierGroup,
  catalogSection,
} from '../../db/schema/catalog.js';
import { ingredient, recipe, supplier } from '../../db/schema/inventory.js';
import {
  menu,
  menuItem,
  menuItemAddOn,
  menuSection,
  modifier,
  modifierGroup,
  offer,
} from '../../db/schema/menus.js';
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
export const CLOSED_WRITABLE_RESOURCES = new Set([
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
      Object.keys(requiredRoles.action ?? {}).some(
        (resource) => !CLOSED_WRITABLE_RESOURCES.has(resource),
      )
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

      case 'sectionId': {
        const row = await this.db.query.menuSection.findFirst({
          columns: {},
          where: eq(menuSection.id, params.sectionId),
          with: { menu: { columns: { organizationId: true } } },
        });

        return row?.menu?.organizationId;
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
              with: {
                menu: { columns: { organizationId: true } },
                menuSection: {
                  columns: {},
                  with: { menu: { columns: { organizationId: true } } },
                },
              },
            },
            menuSection: {
              columns: {},
              with: { menu: { columns: { organizationId: true } } },
            },
          },
        });

        return (
          row?.menuItem?.menu?.organizationId ??
          row?.menuItem?.menuSection?.menu?.organizationId ??
          row?.menuSection?.menu?.organizationId
        );
      }

      case 'addOnId': {
        const row = await this.db.query.menuItemAddOn.findFirst({
          columns: {},
          where: eq(menuItemAddOn.id, params.addOnId),
          with: {
            menuItem: {
              columns: {},
              with: {
                menu: { columns: { organizationId: true } },
                menuSection: {
                  columns: {},
                  with: { menu: { columns: { organizationId: true } } },
                },
              },
            },
          },
        });

        return (
          row?.menuItem?.menu?.organizationId ??
          row?.menuItem?.menuSection?.menu?.organizationId
        );
      }

      case 'groupId': {
        const row = await this.db.query.modifierGroup.findFirst({
          columns: {},
          where: eq(modifierGroup.id, params.groupId),
          with: { menu: { columns: { organizationId: true } } },
        });

        return row?.menu?.organizationId;
      }

      case 'modifierId': {
        const row = await this.db.query.modifier.findFirst({
          columns: {},
          where: eq(modifier.id, params.modifierId),
          with: {
            modifierGroup: {
              columns: {},
              with: { menu: { columns: { organizationId: true } } },
            },
          },
        });

        return row?.modifierGroup?.menu?.organizationId;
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
