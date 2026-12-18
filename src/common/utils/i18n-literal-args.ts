import type { ArgumentsHost } from '@nestjs/common';

import {
  I18nContext,
  type I18nService,
  type TranslateOptions,
} from 'nestjs-i18n';

import type { I18nTranslations } from '../../generated/i18n.generated.js';

const PLACEHOLDER = /\uE000(\d+)\uE001/g;

// nestjs-i18n 把 args 代入翻譯之後才展開結果中的 $t(...)，使用者輸入的字串要在翻譯後才放回，否則會被換成其他翻譯
export const maskStringArgs = <T>(args: T) => {
  const values: string[] = [];
  const masked =
    args && typeof args === 'object' && !Array.isArray(args)
      ? Object.fromEntries(
          Object.entries(args).map(([name, value]) => [
            name,
            typeof value === 'string'
              ? `\uE000${values.push(value) - 1}\uE001`
              : value,
          ]),
        )
      : args;

  return {
    args: masked as T,
    restore: <R>(result: R): R =>
      values.length && typeof result === 'string'
        ? (result.replace(
            PLACEHOLDER,
            (_, index: string) => values[Number(index)],
          ) as R)
        : result,
  };
};

export type LiteralArgsI18n<K> = Pick<I18nService<K>, 't'>;

export const withLiteralArgs = <K>(
  i18n: I18nService<K> | I18nContext<K>,
): LiteralArgsI18n<K> => ({
  t: ((key: string, options?: TranslateOptions) => {
    const { args, restore } = maskStringArgs(options?.args);
    return restore(
      i18n.t(key as never, options && { ...options, args }) as unknown,
    );
  }) as I18nService<K>['t'],
});

export const currentI18n = (host?: ArgumentsHost) => {
  const context = I18nContext.current<I18nTranslations>(host);
  return context && withLiteralArgs(context);
};
