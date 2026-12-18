import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { Request } from 'express';

import type { TabletPurpose } from '../db/schema/tablets.js';

import { TABLET_DEVICE_COOKIE } from './tablet-credentials.js';
import {
  tabletNotPairedError,
  tabletPurposeNotAllowedError,
} from './tablet-errors.js';
import { type PairedTablet, TabletsService } from './tablets.service.js';

const TABLET_PURPOSES_KEY = 'tabletPurposes';

export type AuthenticatedTablet = PairedTablet & { credential: string };

type TabletRequest = Request & { tablet?: AuthenticatedTablet };

@Injectable()
export class TabletDeviceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tabletsService: TabletsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TabletRequest>();
    const credential: unknown = request.cookies?.[TABLET_DEVICE_COOKIE];
    const tablet =
      typeof credential === 'string' && credential
        ? await this.tabletsService.findByCredential(credential)
        : null;
    if (!tablet) throw tabletNotPairedError();

    const purposes = this.reflector.getAllAndOverride<
      TabletPurpose[] | undefined
    >(TABLET_PURPOSES_KEY, [context.getHandler(), context.getClass()]);
    if (purposes?.length && !purposes.includes(tablet.purpose))
      throw tabletPurposeNotAllowedError();

    request.tablet = { ...tablet, credential: credential as string };

    return true;
  }
}

export const RequireTablet = (...purposes: TabletPurpose[]) =>
  applyDecorators(
    SetMetadata(TABLET_PURPOSES_KEY, purposes),
    UseGuards(TabletDeviceGuard),
  );

export const CurrentTablet = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedTablet =>
    context.switchToHttp().getRequest<TabletRequest>().tablet!,
);
