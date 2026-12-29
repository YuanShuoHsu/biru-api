import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const bulletinErrorCodes = [
  'announcementChanged',
  'announcementEndRequired',
  'announcementInvalidPeriod',
  'announcementNotFound',
  'announcementTeamNotFound',
  'handbookChanged',
  'handbookDraftModified',
  'handbookNotFound',
  'handbookSectionNotFound',
  'handbookUnchanged',
  'handoverNoteNotFound',
] as const;

type BulletinErrorCode = (typeof bulletinErrorCodes)[number];

const errorBody = (code: BulletinErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.bulletin.${code}`) ?? code,
});

export const badRequestError = (code: BulletinErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: BulletinErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: BulletinErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
