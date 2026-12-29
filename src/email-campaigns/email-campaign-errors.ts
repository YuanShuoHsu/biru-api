import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const emailCampaignErrorCodes = [
  'actionIncomplete',
  'contentIncomplete',
  'notCancellable',
  'notDraft',
  'notFound',
  'scheduledInPast',
] as const;

type EmailCampaignErrorCode = (typeof emailCampaignErrorCodes)[number];

const errorBody = (code: EmailCampaignErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.emailCampaigns.${code}`) ?? code,
});

export const badRequestError = (code: EmailCampaignErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: EmailCampaignErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: EmailCampaignErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
