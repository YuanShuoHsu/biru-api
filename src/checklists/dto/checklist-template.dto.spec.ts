import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateChecklistTemplateDto,
  UpdateChecklistTemplateDto,
} from './checklist-template.dto.js';

const pipeOptions = { forbidNonWhitelisted: true, whitelist: true };

const errorsOf = async (dto: new () => object, body: object) =>
  (await validate(plainToInstance(dto, body), pipeOptions)).map(
    ({ property }) => property,
  );

describe('ChecklistTemplate DTO', () => {
  const base = {
    name: '開店',
    timing: 'opening',
    items: [{ label: '開燈', type: 'check' }],
  };

  it('新增時 enabled 不能送 null，不傳仍可以', async () => {
    await expect(
      errorsOf(CreateChecklistTemplateDto, { ...base, enabled: null }),
    ).resolves.toEqual(['enabled']);
    await expect(errorsOf(CreateChecklistTemplateDto, base)).resolves.toEqual(
      [],
    );
  });

  it.each(['name', 'timing', 'enabled', 'items'])(
    '更新時 %s 不能送 null',
    async (field) => {
      await expect(
        errorsOf(UpdateChecklistTemplateDto, { [field]: null }),
      ).resolves.toEqual([field]);
    },
  );

  it('更新時欄位都可以不傳，項目的單位與範圍可以是 null', async () => {
    await expect(errorsOf(UpdateChecklistTemplateDto, {})).resolves.toEqual([]);
    await expect(
      errorsOf(UpdateChecklistTemplateDto, {
        items: [
          {
            label: '冷藏庫',
            type: 'number',
            unit: null,
            minValue: null,
            maxValue: null,
          },
        ],
      }),
    ).resolves.toEqual([]);
  });

  it.each([
    ['新增', CreateChecklistTemplateDto],
    ['更新', UpdateChecklistTemplateDto],
  ])('%s時項目不能是空陣列', async (_, dto) => {
    await expect(errorsOf(dto, { ...base, items: [] })).resolves.toEqual([
      'items',
    ]);
  });

  const item = { label: '冷藏庫', type: 'check' };

  it.each([null, '', 'not-a-uuid', 1])('項目的 id 是 %j 時拒絕', async (id) => {
    await expect(
      errorsOf(UpdateChecklistTemplateDto, { items: [{ ...item, id }] }),
    ).resolves.toEqual(['items']);
  });

  it('項目的 id 可以不傳，同一個 id 不能出現兩次', async () => {
    const id = crypto.randomUUID();

    await expect(
      errorsOf(UpdateChecklistTemplateDto, {
        items: [item, item, { ...item, id }],
      }),
    ).resolves.toEqual([]);
    await expect(
      errorsOf(UpdateChecklistTemplateDto, {
        items: [
          { ...item, id },
          { ...item, id },
        ],
      }),
    ).resolves.toEqual(['items']);
  });

  it('expectedUpdatedAt 可以省略，帶的話要是 RFC 3339 時間', async () => {
    expect(
      await errorsOf(UpdateChecklistTemplateDto, {
        expectedUpdatedAt: '2026-12-13T06:22:52.123Z',
      }),
    ).toEqual([]);

    for (const expectedUpdatedAt of ['2026-12-13', null])
      expect(
        await errorsOf(UpdateChecklistTemplateDto, { expectedUpdatedAt }),
      ).toEqual(['expectedUpdatedAt']);
  });
});
