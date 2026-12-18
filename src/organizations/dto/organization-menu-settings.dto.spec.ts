import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateOrganizationMenuSettingsDto } from './organization-menu-settings.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (
    await validate(plainToInstance(UpdateOrganizationMenuSettingsDto, fields))
  ).map(({ property }) => property);

describe('UpdateOrganizationMenuSettingsDto', () => {
  it.each([{}, { allowLocalMenuItems: true }, { allowLocalPricing: false }])(
    'accepts %j',
    async (fields) => {
      expect(await errorsOf(fields)).toEqual([]);
    },
  );

  it.each([
    { allowLocalMenuItems: null },
    { allowLocalPricing: null },
    { allowLocalPricing: 'true' },
  ])('rejects %j', async (fields) => {
    expect(await errorsOf(fields)).toHaveLength(1);
  });
});
