import type { ErrorEvent, EventHint } from '@sentry/nestjs';

import { isUnstorableDateTime, isUnstorableText } from './pg-errors.js';

const DRIZZLE_QUERY_PARAMS = /^(Failed query: [\s\S]*?)\nparams: [\s\S]*$/;

export const withoutSqlParams = (event: ErrorEvent): ErrorEvent => {
  for (const exception of event.exception?.values ?? [])
    if (exception.value)
      exception.value = exception.value.replace(DRIZZLE_QUERY_PARAMS, '$1');
  return event;
};

// https://docs.sentry.io/platforms/javascript/guides/nestjs/configuration/filtering/#using-before-send
export const beforeSend = (
  event: ErrorEvent,
  { originalException }: EventHint,
): ErrorEvent | null =>
  isUnstorableText(originalException) || isUnstorableDateTime(originalException)
    ? null
    : withoutSqlParams(event);
