import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateEquipmentMaintenanceLogDto } from './equipment-maintenance-log.dto.js';
import {
  CreateEquipmentDto,
  CreateEquipmentMaintenanceTaskDto,
  UpdateEquipmentDto,
  UpdateEquipmentMaintenanceTaskDto,
} from './equipment.dto.js';

const errorsOf = async (
  cls: new () => object,
  fields: Record<string, unknown>,
) =>
  (await validate(plainToInstance(cls, fields))).map(
    ({ property }) => property,
  );

describe('CreateEquipmentDto', () => {
  it('accepts equipment with only a name', async () => {
    expect(await errorsOf(CreateEquipmentDto, { name: '咖啡機' })).toEqual([]);
  });

  it.each(['2026-02-30', '2026-01-31T00:00:00Z', '20260131'])(
    'rejects purchasedOn %s',
    async (purchasedOn) => {
      expect(
        await errorsOf(CreateEquipmentDto, { name: '咖啡機', purchasedOn }),
      ).toEqual(['purchasedOn']);
    },
  );

  it('rejects a blank name', async () => {
    expect(await errorsOf(CreateEquipmentDto, { name: '  ' })).toEqual([
      'name',
    ]);
  });
});

describe('UpdateEquipmentDto', () => {
  it('clears optional fields with null but not the name', async () => {
    expect(
      await errorsOf(UpdateEquipmentDto, { brand: null, purchasedOn: null }),
    ).toEqual([]);
    expect(await errorsOf(UpdateEquipmentDto, { name: null })).toEqual([
      'name',
    ]);
  });
});

describe('CreateEquipmentMaintenanceTaskDto', () => {
  it.each([
    [1, []],
    [3650, []],
    [0, ['intervalDays']],
    [3651, ['intervalDays']],
    [1.5, ['intervalDays']],
  ])('intervalDays %s', async (intervalDays, errors) => {
    expect(
      await errorsOf(CreateEquipmentMaintenanceTaskDto, {
        name: '清洗',
        intervalDays,
      }),
    ).toEqual(errors);
  });

  it.each([
    [{ intervalServings: 3000, menuItemIds: ['latte'] }, []],
    [{ intervalServings: 0 }, ['intervalServings']],
    [{ intervalServings: 1_000_001 }, ['intervalServings']],
    [{ menuItemIds: ['latte', 'latte'] }, ['menuItemIds']],
    [{ menuItemIds: 'latte' }, ['menuItemIds']],
    [{ menuItemIds: null }, ['menuItemIds']],
  ])('使用量週期 %j', async (fields, errors) => {
    expect(
      await errorsOf(CreateEquipmentMaintenanceTaskDto, {
        name: '換濾心',
        ...fields,
      }),
    ).toEqual(errors);
  });
});

describe('UpdateEquipmentMaintenanceTaskDto', () => {
  it('以 null 清除其中一種週期，但名稱不能是 null', async () => {
    expect(
      await errorsOf(UpdateEquipmentMaintenanceTaskDto, {
        intervalDays: null,
        intervalServings: null,
      }),
    ).toEqual([]);
    expect(
      await errorsOf(UpdateEquipmentMaintenanceTaskDto, { name: null }),
    ).toEqual(['name']);
    expect(
      await errorsOf(UpdateEquipmentMaintenanceTaskDto, { menuItemIds: null }),
    ).toEqual(['menuItemIds']);
  });
});

describe('CreateEquipmentMaintenanceLogDto', () => {
  it('accepts an empty body or an RFC 3339 time', async () => {
    expect(await errorsOf(CreateEquipmentMaintenanceLogDto, {})).toEqual([]);
    expect(
      await errorsOf(CreateEquipmentMaintenanceLogDto, {
        performedAt: '2026-11-01T09:00:00+08:00',
      }),
    ).toEqual([]);
  });

  it('rejects a time without an offset', async () => {
    expect(
      await errorsOf(CreateEquipmentMaintenanceLogDto, {
        performedAt: '2026-11-01 09:00',
      }),
    ).toEqual(['performedAt']);
  });
});
