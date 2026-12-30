import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';

import { CreateOfferDto } from './create-offer.dto.js';

const pathsOf = (errors: ValidationError[], parent = ''): string[] =>
  errors.flatMap(({ property, children }) => {
    const path = parent ? `${parent}.${property}` : property;
    return children?.length ? pathsOf(children, path) : [path];
  });

const errorsOf = async (fields: object) =>
  pathsOf(await validate(plainToInstance(CreateOfferDto, fields)));

describe('CreateOfferDto', () => {
  it.each(['0', '150', '150.5', '150.00', '99999999.99'])(
    'accepts price %s',
    async (price) => {
      expect(await errorsOf({ price })).toEqual([]);
    },
  );

  it.each(['100000000', '1.234', '-1', '1e5', ''])(
    'rejects price %s, which numeric(10,2) cannot hold',
    async (price) => {
      expect(await errorsOf({ price })).toEqual(['price']);
    },
  );

  it('accepts a sold-out stock level of zero', async () => {
    expect(
      await errorsOf({ price: '100', inventoryLevel: { value: 0 } }),
    ).toEqual([]);
  });

  it('accepts a purchase limit with a whole maxValue', async () => {
    expect(
      await errorsOf({ price: '100', eligibleQuantity: { maxValue: 2 } }),
    ).toEqual([]);
  });

  it.each([0, 1.5, 10000, undefined])(
    'rejects a purchase limit maxValue of %s',
    async (maxValue) => {
      expect(
        await errorsOf({ price: '100', eligibleQuantity: { maxValue } }),
      ).toEqual(['eligibleQuantity.maxValue']);
    },
  );

  it('accepts null stock level fields so an update can remove them', async () => {
    expect(
      await errorsOf({
        price: '100',
        inventoryLevel: { unitText: null, value: null },
      }),
    ).toEqual([]);
  });

  it('rejects a negative stock level', async () => {
    expect(
      await errorsOf({ price: '100', inventoryLevel: { value: -1 } }),
    ).toEqual(['inventoryLevel.value']);
  });

  it.each([0, 44639])(
    'accepts a lead time of %i minutes',
    async (deliveryLeadTimeMinutes) => {
      expect(await errorsOf({ price: '100', deliveryLeadTimeMinutes })).toEqual(
        [],
      );
    },
  );

  it.each([44640, 3000000000])(
    'rejects a lead time of %i minutes, longer than the pickup window',
    async (deliveryLeadTimeMinutes) => {
      expect(await errorsOf({ price: '100', deliveryLeadTimeMinutes })).toEqual(
        ['deliveryLeadTimeMinutes'],
      );
    },
  );

  it('drops the sale price an outdated admin page still sends', async () => {
    const dto = plainToInstance(CreateOfferDto, {
      price: '100',
      priceSpecification: { price: '80' },
    });

    expect(
      await validate(dto, { forbidNonWhitelisted: true, whitelist: true }),
    ).toEqual([]);
    expect(dto.priceSpecification).toBeUndefined();
  });
});
