import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateMemberTierDto } from './update-member-tier.dto.js';

const errorsOf = async (fields: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateMemberTierDto, fields))).map(
    (error) => error.property,
  );

describe('UpdateMemberTierDto', () => {
  it.each(['name', 'threshold'])('rejects a null %s', async (field) => {
    expect(await errorsOf({ [field]: null })).toEqual([field]);
  });

  it.each([0, -1])('rejects a threshold of %s', async (threshold) => {
    expect(await errorsOf({ threshold })).toEqual(['threshold']);
  });

  it('accepts an empty patch', async () => {
    expect(await errorsOf({})).toEqual([]);
  });
});
