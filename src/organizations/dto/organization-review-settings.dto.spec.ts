import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateOrganizationReviewSettingsDto } from './organization-review-settings.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (
    await validate(plainToInstance(UpdateOrganizationReviewSettingsDto, fields))
  ).map(({ property }) => property);

describe('UpdateOrganizationReviewSettingsDto', () => {
  it.each([
    { googleReviewUrl: null },
    { googleReviewUrl: 'https://g.page/r/CbiruCoffee/review' },
  ])('accepts %j', async (fields) => {
    expect(await errorsOf(fields)).toEqual([]);
  });

  it.each([
    {},
    { googleReviewUrl: '' },
    { googleReviewUrl: 'http://g.page/r/CbiruCoffee/review' },
    { googleReviewUrl: 'javascript:alert(1)' },
    { googleReviewUrl: 'https://g.page@evil.example/r/review' },
    { googleReviewUrl: `https://g.page/r/${'a'.repeat(2048)}` },
  ])('rejects %j', async (fields) => {
    expect(await errorsOf(fields)).toEqual(['googleReviewUrl']);
  });
});
