import type { I18nService, TranslateOptions } from 'nestjs-i18n';

const PLACEHOLDER = /\uE000(\d+)\uE001/g;

// nestjs-i18n 代入 args 之後才展開 $t(...)，含使用者輸入的字串值會被當成另一個翻譯 key 展開（node_modules/nestjs-i18n/dist/services/i18n.service.js 的 translateObject）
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
  i18n: I18nService<K>,
): LiteralArgsI18n<K> => ({
  t: ((key: string, options?: TranslateOptions) => {
    const { args, restore } = maskStringArgs(options?.args);
    return restore(
      i18n.t(key as never, options && { ...options, args }) as unknown,
    );
  }) as I18nService<K>['t'],
});
