import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { eq } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { organizationNotFoundError } from '../common/utils/organizations.js';
import type { Language } from '../db/schema/enums.js';
import {
  organization,
  organizationQrSecret,
  organizationWifi,
} from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { waitlistQrToken } from '../waitlist/waitlist-qr-token.js';

import { badRequestError } from './order-errors.js';
import { ORDER_PAGE_MODES } from './order-page-modes.js';
import {
  dineInTableToken,
  isOpenDineInTable,
  orderModeToken,
  type ModeTokenOrderMode,
} from './order-qr-token.js';

// 飲料標示在點餐頁，QR code 上方或下方要以中文註明「掃描此處可獲得標示資訊」或等同意義字樣
// https://www.mohw.gov.tw/dl-77733-4fa783c8-9a5a-4c54-a991-d10339576237.html
const LEGAL_LANGUAGE: Language = 'zh-TW';

export type QrCard = {
  title: string;
  subtitle?: string;
  url: string;
  instruction: string;
  wifi?: string[];
};

export type QrCardStore = Awaited<ReturnType<QrCardsService['storeOf']>>;

@Injectable()
export class QrCardsService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
    private readonly configService: ConfigService,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  async storeOf(organizationId: string) {
    const [store] = await this.db
      .select({
        dineInTableCount: organization.dineInTableCount,
        id: organization.id,
        name: organization.name,
        secret: organizationQrSecret.secret,
        slug: organization.slug,
        ssid: organizationWifi.ssid,
        password: organizationWifi.password,
      })
      .from(organization)
      .innerJoin(
        organizationQrSecret,
        eq(organizationQrSecret.organizationId, organization.id),
      )
      .leftJoin(
        organizationWifi,
        eq(organizationWifi.organizationId, organization.id),
      )
      .where(eq(organization.id, organizationId));
    if (!store) throw organizationNotFoundError();
    return store;
  }

  private orderUrl(slug: string, mode: string, search: Record<string, string>) {
    return `${this.configService.getOrThrow<string>('NEXT_URL')}/order/${mode}/${encodeURIComponent(slug)}?${new URLSearchParams(search)}`;
  }

  tableNumbersOf(
    { dineInTableCount }: QrCardStore,
    tableNumber: number | undefined,
  ): number[] {
    const tables =
      tableNumber !== undefined
        ? [tableNumber]
        : Array.from({ length: dineInTableCount ?? 0 }, (_, i) => i + 1);
    if (
      tables.length === 0 ||
      !tables.every((table) => isOpenDineInTable(dineInTableCount, table))
    )
      throw badRequestError('tableNumberOutOfRange');

    return tables;
  }

  dineInTable(store: QrCardStore, table: number, lang: Language): QrCard {
    return {
      title: this.t('orderModes.dineIn', lang),
      subtitle: this.t('qrCards.table', lang, { tableNumber: String(table) }),
      url: this.orderUrl(store.slug, ORDER_PAGE_MODES.dineIn, {
        tableNumber: String(table),
        tableToken: dineInTableToken(store.id, store.secret, table),
      }),
      instruction: this.orderInstruction(lang),
      wifi: [
        store.ssid && this.t('qrCards.wifiName', lang, { ssid: store.ssid }),
        store.ssid &&
          store.password &&
          this.t('qrCards.wifiPassword', lang, { password: store.password }),
      ].filter((line): line is string => !!line),
    };
  }

  orderMode(
    store: QrCardStore,
    mode: ModeTokenOrderMode,
    lang: Language,
  ): QrCard {
    return {
      title: this.t(`orderModes.${mode}`, lang),
      url: this.orderUrl(store.slug, ORDER_PAGE_MODES[mode], {
        modeToken: orderModeToken(store.id, store.secret, mode),
      }),
      instruction: this.orderInstruction(lang),
    };
  }

  waitlist(store: QrCardStore, lang: Language): QrCard {
    return {
      title: this.t('qrCards.waitlist', lang),
      url: `${this.configService.getOrThrow<string>('NEXT_URL')}/api/organizations/${encodeURIComponent(store.slug)}/waitlist/qr?${new URLSearchParams({ token: waitlistQrToken(store.id, store.secret) })}`,
      instruction: this.t('qrCards.scanToJoinWaitlist', lang),
    };
  }

  private orderInstruction(lang: Language) {
    const labelLines = new Set(
      [lang, LEGAL_LANGUAGE].map((language) =>
        this.t('qrCards.scanForDrinkLabels', language),
      ),
    );

    return [this.t('qrCards.scanToOrder', lang), ...labelLines].join('\n');
  }

  private t(
    key:
      | `orderModes.${'counter' | 'dineIn' | 'driveThru'}`
      | `qrCards.${keyof I18nTranslations['common']['qrCards']}`,
    lang: Language,
    args?: Record<string, string>,
  ) {
    return this.i18n.t(`common.${key}`, { lang, args });
  }
}
