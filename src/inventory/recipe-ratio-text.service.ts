import { Injectable } from '@nestjs/common';

import { I18nService } from 'nestjs-i18n';

import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import type { Language } from '../db/schema/enums.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { localize } from '../menus/menus-public.service.js';

import { RecipesService } from './recipes.service.js';

@Injectable()
export class RecipeRatioTextService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    i18n: I18nService<I18nTranslations>,
    private readonly recipesService: RecipesService,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  async render(recipeId: string, lang: Language): Promise<string> {
    const { name, recipeIngredients = [] } = await this.recipesService.findOne(
      recipeId,
      false,
    );
    const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 });

    return [
      localize(name, lang) ?? '',
      recipeIngredients
        .map(
          ({ approximatePieces, ingredientName, requiredQuantity, unitCode }) =>
            this.i18n.t(
              approximatePieces
                ? 'common.inventory.recipeRatio.materialWithPieces'
                : 'common.inventory.recipeRatio.material',
              {
                lang,
                args: {
                  count: number.format(approximatePieces?.count ?? 0),
                  name: localize(ingredientName, lang) ?? '',
                  pieceUnit: localize(approximatePieces?.unitText, lang) ?? '',
                  quantity: number.format(Number(requiredQuantity)),
                  unit: this.i18n.t(`mail.low_stock_digest.units.${unitCode}`, {
                    lang,
                  }),
                },
              },
            ),
        )
        .join(this.i18n.t('common.inventory.recipeRatio.separator', { lang })),
    ]
      .filter(Boolean)
      .join('\n');
  }
}
