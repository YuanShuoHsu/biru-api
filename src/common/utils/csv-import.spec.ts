import { IsEnum, IsIn, IsOptional, IsString } from 'class-validator';
import { I18nContext } from 'nestjs-i18n';

import type { LocalizedText } from '../../db/schema/enums.js';
import {
  IsCompleteLocalizedText,
  IsLocalizedText,
  IsRequiredLocalizedText,
} from '../decorators/is-localized-text.decorator.js';

import { csvLocalizedText, validateCsvRows } from './csv-import.js';

class RowDto {
  @IsLocalizedText()
  @IsCompleteLocalizedText()
  name: LocalizedText;

  @IsLocalizedText()
  @IsRequiredLocalizedText()
  title: LocalizedText;

  @IsOptional()
  @IsEnum(['Hot', 'Iced'], { each: true })
  temperatures?: string[];

  @IsIn(['GRM', 'H87'])
  unitCode: string;

  @IsString()
  group: string;
}

const FULL_NAME = {
  'name.zh-TW': '拿鐵',
  'name.en': 'Latte',
  'name.ja': 'ラテ',
  'name.ko': '라떼',
  'name.zh-CN': '拿铁',
};

const errorsOf = async (record: Record<string, string>) => {
  const csv = [Object.keys(record), Object.values(record)]
    .map((cells) => cells.join(','))
    .join('\n');
  const [{ errors }] = await validateCsvRows(
    Buffer.from(csv),
    RowDto,
    ({ group, temperatures, unitCode, fax, ...columns }) => ({
      ...(fax !== undefined && { fax: fax || undefined }),
      group: group || null,
      name: csvLocalizedText(columns, 'name.'),
      temperatures: temperatures ? temperatures.split(' ') : undefined,
      title: csvLocalizedText(columns, 'title.'),
      unitCode,
    }),
  );

  return errors.map(({ code, column, message }) => ({ code, column, message }));
};

describe('validateCsvRows', () => {
  beforeEach(() => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: (_key: string, { args }: { args: Record<string, unknown> }) =>
        String(args.columns ?? args.values ?? args.column),
    } as unknown as I18nContext);
  });

  afterEach(() => vi.restoreAllMocks());

  const valid = {
    ...FULL_NAME,
    'title.zh-TW': '甲',
    temperatures: 'Hot',
    unitCode: 'GRM',
    group: '咖啡',
  };

  it('全部符合時沒有錯誤', async () => {
    expect(await errorsOf(valid)).toEqual([]);
  });

  it('列出缺少的語言欄位，沒有那一欄也算', async () => {
    const { 'name.ko': _, ...record } = valid;

    expect(await errorsOf({ ...record, 'name.ja': ' ' })).toEqual([
      {
        code: 'importValueRequired',
        column: 'name',
        message: 'name.ja, name.ko',
      },
    ]);
    expect(await errorsOf({ ...valid, 'title.zh-TW': '' })).toEqual([
      { code: 'importValueRequired', column: 'title', message: 'title.zh-TW' },
    ]);
  });

  it('只能填固定值的欄位列出可填的值', async () => {
    expect(
      await errorsOf({ ...valid, temperatures: 'Hot Warm', unitCode: '克' }),
    ).toEqual([
      {
        code: 'importValueNotAllowed',
        column: 'temperatures',
        message: 'Hot, Iced',
      },
      {
        code: 'importValueNotAllowed',
        column: 'unitCode',
        message: 'GRM, H87',
      },
    ]);
  });

  it('必填欄位空白時說不能空白，範本以外的欄位仍是無效', async () => {
    expect(await errorsOf({ ...valid, fax: '', group: '' })).toEqual([
      { code: 'importValueInvalid', column: 'fax', message: 'fax' },
      { code: 'importValueRequired', column: 'group', message: 'group' },
    ]);
  });
});
