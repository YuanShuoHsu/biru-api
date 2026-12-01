import { ConflictException, NotFoundException } from '@nestjs/common';

import { I18nContext } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

export const memberTierErrorCodes = [
  'memberTierBaseRequired',
  'memberTierNotFound',
  'memberTierThresholdTaken',
] as const;

export type MemberTierErrorCode = (typeof memberTierErrorCodes)[number];

const errorBody = (code: MemberTierErrorCode) => ({
  code,
  message:
    I18nContext.current<I18nTranslations>()?.t(`common.memberTiers.${code}`) ??
    code,
});

export const conflictError = (code: MemberTierErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: MemberTierErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
