import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const checklistErrorCodes = [
  'checklistActionNoteRequired',
  'checklistBusinessDateChanged',
  'checklistItemAlreadyFilled',
  'checklistItemInvalidRange',
  'checklistItemNotFound',
  'checklistItemValueRequired',
  'checklistTemplateNotFound',
] as const;

type ChecklistErrorCode = (typeof checklistErrorCodes)[number];

const errorBody = (code: ChecklistErrorCode) => ({
  code,
  message: currentI18n()?.t(`common.checklists.${code}`) ?? code,
});

export const badRequestError = (code: ChecklistErrorCode) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code) });

export const conflictError = (code: ChecklistErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: ChecklistErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
