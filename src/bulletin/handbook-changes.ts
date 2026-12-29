import type { HandbookSection } from '../db/schema/bulletin.js';

import type { HandbookChangeDto } from './dto/handbook.dto.js';

export const handbookChanges = (
  before: HandbookSection[],
  after: HandbookSection[],
): HandbookChangeDto[] => {
  const previous = new Map(before.map((section) => [section.id, section]));
  const currentIds = new Set(after.map(({ id }) => id));

  return [
    ...after.flatMap(({ id, title, content }): HandbookChangeDto[] => {
      const old = previous.get(id);
      if (!old) return [{ sectionId: id, title, type: 'added' }];

      return old.title === title && old.content === content
        ? []
        : [{ sectionId: id, title, type: 'updated' }];
    }),
    ...before
      .filter(({ id }) => !currentIds.has(id))
      .map(({ id, title }): HandbookChangeDto => ({
        sectionId: id,
        title,
        type: 'removed',
      })),
  ];
};

export const isSameHandbook = (
  before: HandbookSection[],
  after: HandbookSection[],
): boolean =>
  before.length === after.length &&
  !handbookChanges(before, after).length &&
  before.every(({ id }, index) => id === after[index].id);
