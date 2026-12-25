// https://better-auth.com/docs/authentication/line
// https://developers.line.biz/en/docs/line-login/integrate-line-login/#scopes

export const LINE_PROVIDER_ID = 'line' as const;

export const lineLoginEnabled = () =>
  !!process.env.LINE_CLIENT_ID && !!process.env.LINE_CLIENT_SECRET;

// 只用來確認新客資格：不要求 email 權限，所以 better-auth 會以 email_not_found 拒絕用 LINE 登入或註冊
export const lineProviders = () =>
  lineLoginEnabled()
    ? {
        [LINE_PROVIDER_ID]: {
          clientId: process.env.LINE_CLIENT_ID!,
          clientSecret: process.env.LINE_CLIENT_SECRET!,
          disableDefaultScope: true,
          // updateUserInfoOnLink 會用 LINE 給的空白名字蓋掉會員姓名
          mapProfileToUser: () => ({ name: undefined }),
          scope: ['openid'],
        },
      }
    : {};
