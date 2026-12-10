import type { I18nService } from 'nestjs-i18n';

import { maskStringArgs, withLiteralArgs } from './i18n-literal-args.js';

describe('maskStringArgs', () => {
  it('只遮字串值，翻譯後放回原值', () => {
    const { args, restore } = maskStringArgs({
      name: '$t(common.title)',
      count: 2,
    });

    expect(args.count).toBe(2);
    expect(args.name).not.toContain('$t(');
    expect(restore(`${args.name}：${args.count}`)).toBe('$t(common.title)：2');
  });

  it('沒有物件 args 或結果不是字串時原樣回傳', () => {
    expect(maskStringArgs(undefined).args).toBeUndefined();
    const result = { key: 'value' };
    expect(maskStringArgs({ name: 'a' }).restore(result)).toBe(result);
  });
});

describe('withLiteralArgs', () => {
  it('把遮過的 args 交給 i18n.t，回傳放回原值的翻譯', () => {
    const t = vi.fn(
      (_key: string, { args }: { args: { name: string } }) =>
        `你好，${args.name}`,
    );
    const i18n = withLiteralArgs({ t } as unknown as I18nService);

    expect(
      i18n.t('common.greeting', { lang: 'zh-TW', args: { name: '$t(x)' } }),
    ).toBe('你好，$t(x)');
    expect(t.mock.calls[0][1].args.name).not.toContain('$t(');
  });
});
