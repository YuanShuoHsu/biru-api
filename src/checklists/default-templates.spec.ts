import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { DEFAULT_CHECKLIST_TEMPLATES } from './default-templates.js';
import { CreateChecklistTemplateDto } from './dto/checklist-template.dto.js';

describe('DEFAULT_CHECKLIST_TEMPLATES', () => {
  it.each(DEFAULT_CHECKLIST_TEMPLATES)(
    '$name 符合新增範本的規則，店長編輯後可以原樣存回',
    async (template) => {
      await expect(
        validate(plainToInstance(CreateChecklistTemplateDto, template), {
          forbidNonWhitelisted: true,
          whitelist: true,
        }),
      ).resolves.toEqual([]);
    },
  );

  it('四台冰箱、炸油與錢櫃現金填數值，其他項目勾選', () => {
    const numbers = DEFAULT_CHECKLIST_TEMPLATES.map(({ timing, items }) => ({
      timing,
      items: items
        .filter(({ type }) => type === 'number')
        .map(({ unit, minValue, maxValue }) => [unit, minValue, maxValue]),
    }));

    expect(numbers).toEqual([
      {
        timing: 'opening',
        items: [
          ['°C', 0, 7],
          ['°C', undefined, -18],
          ['°C', 0, 7],
          ['°C', undefined, -18],
          ['元', 0, undefined],
        ],
      },
      {
        timing: 'closing',
        items: [
          ['%', 0, 24.9],
          ['元', 0, undefined],
        ],
      },
    ]);
  });
});
