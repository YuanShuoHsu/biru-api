import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  CreateCatalogSectionDto,
  CreateStoreCatalogSectionDto,
} from './create-catalog-section.dto.js';
import {
  UpdateCatalogSectionDto,
  UpdateStoreCatalogSectionDto,
} from './update-catalog-section.dto.js';

const name = {
  en: 'Drinks',
  ja: 'ドリンク',
  ko: '음료',
  'zh-CN': '饮品',
  'zh-TW': '飲品',
};

const errorsOf = async (cls: new () => object, staffBenefit: unknown) =>
  (
    await validate(plainToInstance(cls, { name, staffBenefit }), {
      forbidNonWhitelisted: true,
      whitelist: true,
    })
  ).map(({ property }) => property);

describe('catalog section staff benefit', () => {
  it.each([CreateCatalogSectionDto, UpdateCatalogSectionDto])(
    '%p 接受員工餐、員工飲料與 null，拒絕其他值',
    async (cls) => {
      expect(await errorsOf(cls, 'meal')).toEqual([]);
      expect(await errorsOf(cls, 'drink')).toEqual([]);
      expect(await errorsOf(cls, null)).toEqual([]);
      expect(await errorsOf(cls, 'dessert')).toEqual(['staffBenefit']);
    },
  );

  it.each([CreateStoreCatalogSectionDto, UpdateStoreCatalogSectionDto])(
    '%p 不讓門市自己設定獨家分類的員工福利',
    async (cls) => {
      expect(await errorsOf(cls, 'meal')).toEqual(['staffBenefit']);
    },
  );
});
