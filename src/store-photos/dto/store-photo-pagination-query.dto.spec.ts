import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { StorePhotoPaginationQueryDto } from './store-photo-pagination-query.dto.js';

const parse = (query: Record<string, unknown>) =>
  plainToInstance(StorePhotoPaginationQueryDto, query);

const invalidProperties = async (query: Record<string, unknown>) =>
  (await validate(parse(query))).map(({ property }) => property);

describe('StorePhotoPaginationQueryDto', () => {
  it('defaults to the first page of 10', () => {
    expect(parse({})).toMatchObject({ limit: 10, offset: 0 });
  });

  it('accepts a full store photo query string', async () => {
    const query = parse({
      filterField: 'createdAt',
      filterOperator: 'after',
      filterValue: '2026-10-01',
      limit: '25',
      offset: '50',
      quickFilterEnums: 'isActive:true',
      quickFilterValue: '吧台',
      sortBy: 'alt',
      sortDirection: 'desc',
    });

    expect(await validate(query)).toEqual([]);
    expect(query).toMatchObject({
      limit: 25,
      offset: 50,
      quickFilterEnums: ['isActive:true'],
    });
  });

  it.each([
    [{ limit: '101' }, 'limit'],
    [{ offset: '-1' }, 'offset'],
    [{ filterField: 'image' }, 'filterField'],
    [{ filterField: 'url' }, 'filterField'],
    [{ sortBy: 'sortOrder' }, 'sortBy'],
    [{ sortBy: 'url' }, 'sortBy'],
  ])('rejects %j', async (query, property) => {
    expect(await invalidProperties(query)).toEqual([property]);
  });
});
