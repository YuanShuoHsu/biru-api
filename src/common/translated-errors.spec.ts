import { readdirSync, readFileSync } from 'node:fs';

const modulesWithErrorCodes = [
  'attendance',
  'banners',
  'bulletin',
  'cash-devices',
  'checklists',
  'coupons',
  'deleted-records',
  'ecpay',
  'equipment',
  'inventory',
  'menus',
  'operating-costs',
  'orders',
  'organizations',
  'points',
  'quant',
  'reports',
  'shared-carts',
  'store-layout',
  'store-photos',
  'users',
  'waitlist',
];

describe('翻譯過的錯誤都帶代碼', () => {
  it.each(modulesWithErrorCodes)(
    'src/%s 不再直接以翻譯訊息建立例外',
    (module) => {
      const offenders = readdirSync(`src/${module}`, { recursive: true })
        .map(String)
        .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
        .filter((file) =>
          /Exception\(\s*this\.(i18n\.)?t\(/.test(
            readFileSync(`src/${module}/${file}`, 'utf8'),
          ),
        );

      expect(offenders).toEqual([]);
    },
  );

  it('src 不以寫死的文字建立例外', () => {
    const offenders = readdirSync('src', { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
      .filter((file) =>
        // 只由 ${ } 開頭的模板是原樣轉傳外部回應（例如綠界的 RtnMsg，#309），不是寫死的文字
        /Exception\(\s*(['"][^'"]|`(?!\$\{))/.test(
          readFileSync(`src/${file}`, 'utf8'),
        ),
      );

    expect(offenders).toEqual([]);
  });
});
