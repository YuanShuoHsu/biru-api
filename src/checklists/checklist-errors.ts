import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { currentI18n } from '../common/utils/i18n-literal-args.js';

export const checklistErrorCodes = [
  'checklistActionNoteRequired',
  'checklistBusinessDateChanged',
  'checklistExportTooLarge',
  'checklistItemAlreadyFilled',
  'checklistItemInvalidRange',
  'checklistItemNotFound',
  'checklistItemValueRequired',
  'checklistTemplateModified',
  'checklistTemplateNotFound',
] as const;

type ChecklistErrorCode = (typeof checklistErrorCodes)[number];

const errorBody = (
  code: ChecklistErrorCode,
  args?: Record<string, unknown>,
) => ({
  code,
  message: currentI18n()?.t(`common.checklists.${code}`, { args }) ?? code,
});

export const badRequestError = (
  code: ChecklistErrorCode,
  args?: Record<string, unknown>,
) =>
  new BadRequestException({ error: 'Bad Request', ...errorBody(code, args) });

export const conflictError = (code: ChecklistErrorCode) =>
  new ConflictException({ error: 'Conflict', ...errorBody(code) });

export const notFoundError = (code: ChecklistErrorCode) =>
  new NotFoundException({ error: 'Not Found', ...errorBody(code) });
