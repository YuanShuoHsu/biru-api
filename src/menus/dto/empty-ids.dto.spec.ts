import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateMenuItemAddOnDto } from './create-menu-item-add-on.dto.js';
import { CreateMenuItemDto } from './create-menu-item.dto.js';
import { CreateMenuSectionDto } from './create-menu-section.dto.js';
import { UpdateMenuItemAddOnDto } from './update-menu-item-add-on.dto.js';
import { UpdateMenuItemDto } from './update-menu-item.dto.js';
import { UpdateMenuSectionDto } from './update-menu-section.dto.js';

const errorsOf = async (cls: new () => object, fields: object) =>
  (await validate(plainToInstance(cls, fields))).map(
    ({ property }) => property,
  );

describe('menu DTO foreign key ids', () => {
  it.each([
    [CreateMenuSectionDto, 'parentSectionId'],
    [CreateMenuSectionDto, 'orderTicketPrinterId'],
    [UpdateMenuSectionDto, 'parentSectionId'],
    [UpdateMenuSectionDto, 'orderTicketPrinterId'],
    [CreateMenuItemDto, 'orderTicketPrinterId'],
    [UpdateMenuItemDto, 'orderTicketPrinterId'],
    [CreateMenuItemAddOnDto, 'addOnMenuItemId'],
    [CreateMenuItemAddOnDto, 'addOnMenuSectionId'],
    [UpdateMenuItemAddOnDto, 'addOnMenuItemId'],
    [UpdateMenuItemAddOnDto, 'addOnMenuSectionId'],
  ] as const)('%o rejects an empty %s', async (cls, field) => {
    expect(await errorsOf(cls, { [field]: '' })).toContain(field);
  });

  it.each([
    [UpdateMenuSectionDto, 'parentSectionId'],
    [UpdateMenuSectionDto, 'orderTicketPrinterId'],
    [UpdateMenuItemDto, 'orderTicketPrinterId'],
    [UpdateMenuItemAddOnDto, 'addOnMenuItemId'],
    [UpdateMenuItemAddOnDto, 'addOnMenuSectionId'],
  ] as const)('%o still clears %s with null', async (cls, field) => {
    expect(await errorsOf(cls, { [field]: null })).toEqual([]);
  });
});
