import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  UpdateModifierAvailabilityDto,
  UpdateOfferAvailabilityDto,
} from './update-offer-availability.dto.js';

describe.each([UpdateModifierAvailabilityDto, UpdateOfferAvailabilityDto])(
  '%o',
  (cls) => {
    const errorsOf = async (fields: object) =>
      (await validate(plainToInstance(cls, fields))).map(
        ({ property }) => property,
      );

    it('可以只送剩餘數量，不必帶供應狀態', async () => {
      await expect(errorsOf({ inventoryLevel: { value: 5 } })).resolves.toEqual(
        [],
      );
    });

    it.each([null, 'Unknown'])('供應狀態不收 %o', async (availability) => {
      await expect(errorsOf({ availability })).resolves.toEqual([
        'availability',
      ]);
    });
  },
);
