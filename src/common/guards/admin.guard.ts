import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import { Request } from 'express';

import type { Auth } from '../../auth/index.js';
import { hasTwoFactorSession } from '../../auth/login-method.js';
import { accessForbiddenError } from '../utils/access-forbidden-error.js';
import { twoFactorRequiredError } from '../utils/two-factor-required-error.js';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private authService: AuthService<Auth>) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const session = await this.authService.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });

    if (session?.user.role !== 'admin') throw accessForbiddenError(context);
    if (!hasTwoFactorSession(session)) throw twoFactorRequiredError(context);

    return true;
  }
}
