// https://better-auth.com/docs/concepts/oauth#passing-additional-data-through-oauth-flow

import { getOAuthState } from 'better-auth/api';

export const signedUpWithSubscription = async (
  context: { path?: string } | null,
) =>
  !!context?.path?.startsWith('/callback/') &&
  (await getOAuthState())?.emailSubscribed === true;
