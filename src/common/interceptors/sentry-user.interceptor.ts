// https://docs.sentry.io/platforms/javascript/guides/nestjs/enriching-events/identify-user/

import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';

import { setUser } from '@sentry/nestjs';
import type { Observable } from 'rxjs';

@Injectable()
export class SentryUserInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const { user } = context
        .switchToHttp()
        .getRequest<{ user?: { id: string } | null }>();
      setUser(user ? { id: user.id } : null);
    }
    return next.handle();
  }
}
