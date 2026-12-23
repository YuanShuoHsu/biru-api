import { PASSKEY_ERROR_CODES } from '@better-auth/passkey';
import { organization, TWO_FACTOR_ERROR_CODES } from 'better-auth/plugins';
import { readFileSync } from 'node:fs';

import { languagesEnum } from '../db/schema/enums.js';

const translations = Object.fromEntries(
  languagesEnum.enumValues.map((lang) => [
    lang,
    JSON.parse(readFileSync(`src/i18n/${lang}/auth.json`, 'utf8')) as Record<
      string,
      string
    >,
  ]),
);

describe('better-auth 錯誤翻譯', () => {
  it.each(languagesEnum.enumValues)('%s 翻譯了每個兩步驟驗證錯誤碼', (lang) => {
    expect(
      Object.keys(TWO_FACTOR_ERROR_CODES).filter(
        (code) => !translations[lang][code],
      ),
    ).toEqual([]);
  });

  it.each(languagesEnum.enumValues)('%s 翻譯了每個 passkey 錯誤碼', (lang) => {
    expect(
      Object.keys(PASSKEY_ERROR_CODES).filter(
        (code) => !translations[lang][code],
      ),
    ).toEqual([]);
  });

  // 這些代碼屬於沒開啟的自訂角色、數量上限，或前後台沒有呼叫的端點
  const UNREACHABLE_ORGANIZATION_CODES = [
    'CANNOT_DELETE_A_PRE_DEFINED_ROLE',
    'EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION',
    'FAILED_TO_RETRIEVE_INVITATION',
    'INVALID_RESOURCE',
    'INVALID_TEAM_ID',
    'MISSING_AC_INSTANCE',
    'ROLE_IS_ASSIGNED_TO_MEMBERS',
    'ROLE_NAME_IS_ALREADY_TAKEN',
    'ROLE_NOT_FOUND',
    'TEAM_ALREADY_EXISTS',
    'TEAM_MEMBER_LIMIT_REACHED',
    'TOO_MANY_ROLES',
    'UNABLE_TO_REMOVE_LAST_TEAM',
    'YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_TEAM',
    'YOU_ARE_NOT_ALLOWED_TO_CREATE_A_ROLE',
    'YOU_ARE_NOT_ALLOWED_TO_DELETE_A_ROLE',
    'YOU_ARE_NOT_ALLOWED_TO_GET_A_ROLE',
    'YOU_ARE_NOT_ALLOWED_TO_LIST_A_ROLE',
    'YOU_ARE_NOT_ALLOWED_TO_LIST_INVITATIONS',
    'YOU_ARE_NOT_ALLOWED_TO_READ_A_ROLE',
    'YOU_ARE_NOT_ALLOWED_TO_UPDATE_A_ROLE',
    'YOU_DO_NOT_HAVE_AN_ACTIVE_TEAM',
    'YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS',
    'YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_TEAMS',
    'YOU_MUST_BE_IN_AN_ORGANIZATION_TO_CREATE_A_ROLE',
  ];

  it.each(languagesEnum.enumValues)('%s 翻譯了會遇到的組織錯誤碼', (lang) => {
    expect(
      Object.keys(organization().$ERROR_CODES).filter(
        (code) =>
          !translations[lang][code] &&
          !UNREACHABLE_ORGANIZATION_CODES.includes(code),
      ),
    ).toEqual([]);
  });
});
