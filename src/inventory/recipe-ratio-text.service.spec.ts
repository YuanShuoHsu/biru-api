import { join } from 'node:path';

import { Test, type TestingModule } from '@nestjs/testing';
import { I18nModule, I18nService } from 'nestjs-i18n';

import type { I18nTranslations } from '../generated/i18n.generated.js';

import { RecipeRatioTextService } from './recipe-ratio-text.service.js';
import type { RecipesService } from './recipes.service.js';

const EGGS = { count: 3, unitText: { en: 'eggs', 'zh-TW': '顆' } };

const RECIPE = {
  name: { en: '6-inch Basque', 'zh-TW': '6 吋巴斯克' },
  recipeIngredients: [
    {
      approximatePieces: null,
      ingredientName: { en: 'Cream cheese', 'zh-TW': '奶油乳酪' },
      requiredQuantity: '300.000',
      unitCode: 'GRM',
    },
    {
      approximatePieces: EGGS,
      ingredientName: { en: 'Egg', 'zh-TW': '全蛋' },
      requiredQuantity: '160.000',
      unitCode: 'GRM',
    },
    {
      approximatePieces: null,
      ingredientName: { 'zh-TW': '鹽' },
      requiredQuantity: '0.800',
      unitCode: 'GRM',
    },
  ],
};

describe('RecipeRatioTextService', () => {
  let moduleRef: TestingModule;
  let service: RecipeRatioTextService;
  const findOne = vi.fn();

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          fallbackLanguage: 'zh-TW',
          loaderOptions: { path: join(import.meta.dirname, '../i18n/') },
        }),
      ],
    }).compile();
    service = new RecipeRatioTextService(
      moduleRef.get<I18nService<I18nTranslations>>(I18nService),
      { findOne } as unknown as RecipesService,
    );
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  it('第一行是品名，材料依序用冒號隔開，有約略個數的標明「約」', async () => {
    findOne.mockResolvedValue(RECIPE);

    await expect(service.render('basque', 'zh-TW')).resolves.toBe(
      '6 吋巴斯克\n奶油乳酪 300g：全蛋 160g（約 3 顆）：鹽 0.8g',
    );
    expect(findOne).toHaveBeenCalledWith('basque', false);
  });

  it('依語系產生，沒有該語系名稱的材料用預設語系', async () => {
    findOne.mockResolvedValue(RECIPE);

    await expect(service.render('basque', 'en')).resolves.toBe(
      '6-inch Basque\nCream cheese 300g : Egg 160g (approx. 3 eggs) : 鹽 0.8g',
    );
  });

  it('還沒有材料的食譜只有品名', async () => {
    findOne.mockResolvedValue({ ...RECIPE, recipeIngredients: [] });

    await expect(service.render('basque', 'zh-TW')).resolves.toBe('6 吋巴斯克');
  });
});
