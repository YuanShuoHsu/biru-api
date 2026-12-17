import type { CallHandler, ExecutionContext } from '@nestjs/common';

import { getIsolationScope } from '@sentry/nestjs';
import { of } from 'rxjs';

import { SentryUserInterceptor } from './sentry-user.interceptor.js';

describe('SentryUserInterceptor', () => {
  const intercept = (user: { id: string; email: string } | null) =>
    new SentryUserInterceptor().intercept(
      {
        getType: () => 'http',
        switchToHttp: () => ({ getRequest: () => ({ user }) }),
      } as unknown as ExecutionContext,
      { handle: () => of(null) } as CallHandler,
    );

  afterEach(() => {
    getIsolationScope().setUser(null);
  });

  it('只帶使用者 id', () => {
    intercept({ id: 'user-1', email: 'a@b.com' });

    expect(getIsolationScope().getUser()).toEqual({ id: 'user-1' });
  });

  it('未登入時清掉使用者', () => {
    intercept({ id: 'user-1', email: 'a@b.com' });
    intercept(null);

    expect(getIsolationScope().getUser()).toEqual({});
  });
});
