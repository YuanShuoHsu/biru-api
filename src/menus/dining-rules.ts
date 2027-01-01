import { eq } from 'drizzle-orm';

import { hasLocalizedText } from '../common/utils/localized-text.js';
import {
  languagesEnum,
  type Language,
  type LocalizedText,
} from '../db/schema/enums.js';
import type { DiningRules, Menu } from '../db/schema/menus.js';
import { organization, organizationWifi } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

export type StoreDiningRules = {
  description: LocalizedText | null;
  followsBrand: boolean;
  hidesWifi: boolean;
  name: LocalizedText;
};

export const findBrandDiningRules = (
  db: Pick<DrizzleDB, 'query'>,
): Promise<DiningRules | undefined> => db.query.diningRules.findFirst();

const EXTRA_RULES_TITLE: Record<Language, string> = {
  'zh-TW': '本店規定',
  'zh-CN': '本店规定',
  en: 'At This Store',
  ja: '当店のルール',
  ko: '이 매장 규칙',
};

const withExtraRules = (
  description: LocalizedText | null,
  extra: LocalizedText | null,
): LocalizedText | null => {
  if (!hasLocalizedText(extra)) return description;

  const combined: LocalizedText = {};
  for (const lang of languagesEnum.enumValues) {
    const rules = extra?.[lang]?.trim();
    const text = [
      description?.[lang],
      rules && `【${EXTRA_RULES_TITLE[lang]}】\n${rules}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    if (text) combined[lang] = text;
  }

  return combined;
};

// 沒設定 Wi-Fi 的門市，桌卡不印密碼，品牌內容提到 Wi-Fi 的標籤與規定也不顯示
const WIFI_PATTERN = /wi-?fi|와이파이/i;

const DRIVE_THRU_PATTERN =
  /[貓猫]速通|得[來来]速|meow[- ]?thr(u|ough)|drive[- ]?thr(u|ough)|ニャンスルー|ドライブスルー|냥스루|드라이브 ?스루/i;

const withoutLines = (text: string, pattern: RegExp): string =>
  text
    .split('\n')
    .map((line) =>
      line.startsWith('#')
        ? line
            .split(' ')
            .filter((tag) => !pattern.test(tag))
            .join(' ')
        : line,
    )
    .filter((line) => !pattern.test(line))
    .join('\n')
    .trim();

const mentions = (
  description: LocalizedText | null,
  pattern: RegExp,
): boolean =>
  Object.values(description ?? {}).some((text) => pattern.test(text));

const hideLines = (
  description: LocalizedText,
  pattern: RegExp,
): LocalizedText =>
  Object.fromEntries(
    Object.entries(description).map(([lang, text]) => [
      lang,
      withoutLines(text, pattern),
    ]),
  );

// 標題與內容要一起取自同一邊，否則會出現品牌內容配門市標題
export const findStoreDiningRules = async (
  db: Pick<DrizzleDB, 'query'>,
  {
    description,
    extraDiningRules,
    name,
    organizationId,
  }: Pick<Menu, 'description' | 'extraDiningRules' | 'name' | 'organizationId'>,
): Promise<StoreDiningRules> => {
  if (hasLocalizedText(description))
    return { description, followsBrand: false, hidesWifi: false, name };

  const [brand, store, wifi] = await Promise.all([
    findBrandDiningRules(db),
    db.query.organization.findFirst({
      columns: { driveThruEnabled: true },
      where: eq(organization.id, organizationId),
    }),
    db.query.organizationWifi.findFirst({
      columns: { ssid: true },
      where: eq(organizationWifi.organizationId, organizationId),
    }),
  ]);
  const shared = brand?.description ?? null;
  const hidesWifi = !wifi?.ssid && mentions(shared, WIFI_PATTERN);
  const hiddenPatterns = [
    ...(store?.driveThruEnabled ? [] : [DRIVE_THRU_PATTERN]),
    ...(hidesWifi ? [WIFI_PATTERN] : []),
  ];

  return {
    description: withExtraRules(
      shared && hiddenPatterns.reduce(hideLines, shared),
      extraDiningRules,
    ),
    followsBrand: true,
    hidesWifi,
    name: brand?.name ?? name,
  };
};
