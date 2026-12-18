import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { OrganizationListQueryDto } from './organization-list-query.dto.js';

const parse = async (query: Record<string, string>) => {
  const dto = plainToInstance(OrganizationListQueryDto, query);
  const errors = await validate(dto);
  return { dto, properties: errors.map(({ property }) => property) };
};

describe('OrganizationListQueryDto', () => {
  it.each([
    ['true', true],
    ['false', false],
  ])('includeClosed=%s 轉成 %s', async (value, expected) => {
    const { dto, properties } = await parse({ includeClosed: value });
    expect(properties).toEqual([]);
    expect(dto.includeClosed).toBe(expected);
  });

  it('省略 includeClosed 時通過驗證', async () => {
    const { dto, properties } = await parse({});
    expect(properties).toEqual([]);
    expect(dto.includeClosed).toBeUndefined();
  });

  it.each(['1', 'TRUE', 'yes', ''])(
    'includeClosed=%j 不能默默變成 false',
    async (value) => {
      const { properties } = await parse({ includeClosed: value });
      expect(properties).toEqual(['includeClosed']);
    },
  );
});
