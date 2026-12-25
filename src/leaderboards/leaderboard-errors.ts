import { BadRequestException } from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const leaderboardErrorCodes = [
  'gameRunRejected',
  'leaderboardConsentRequired',
  'leaderboardNicknameRequired',
  'leaderboardNicknameReserved',
] as const;

type LeaderboardErrorCode = (typeof leaderboardErrorCodes)[number];

export const badRequestError = (code: LeaderboardErrorCode) =>
  new BadRequestException({
    error: 'Bad Request',
    code,
    message: currentI18n()?.t(`common.leaderboards.${code}`) ?? code,
  });
