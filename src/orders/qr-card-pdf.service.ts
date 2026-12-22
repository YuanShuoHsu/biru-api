import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { eq } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';
import QRCode from 'qrcode';

import { PRODUCT_NAME } from '../common/constants/product.js';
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
import {
  BLUE_GREY,
  BOLD,
  type Cmyk,
  createFontText,
  createPdfDocument,
  INK,
  mm,
  MUTED,
  px,
  REGULAR,
} from '../menus/menu-pdf-layout.js';
import { waitlistQrToken } from '../waitlist/waitlist-qr-token.js';

import { badRequestError } from './order-errors.js';
import { ORDER_PAGE_MODES } from './order-page-modes.js';
import {
  dineInTableToken,
  isOpenDineInTable,
  orderModeToken,
  type ModeTokenOrderMode,
} from './order-qr-token.js';

type Card = {
  title: string;
  subtitle?: string;
  url: string;
  instruction: string;
  wifi?: string[];
};

const MARGIN = mm(10);
const GAP = mm(5);
const QR_MAX_SIZE = mm(62);
const QR_MIN_SIZE = mm(30);
// https://github.com/soldair/node-qrcode/blob/v1.5.4/README.md#margin
const QR_QUIET_MODULES = 4;

@Injectable()
export class QrCardPdfService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
    private readonly configService: ConfigService,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  private async storeOf(organizationId: string) {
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

  async dineInTables(
    organizationId: string,
    tableNumber: number | undefined,
    lang: Language,
  ): Promise<Buffer> {
    const store = await this.storeOf(organizationId);
    const tables =
      tableNumber !== undefined
        ? [tableNumber]
        : Array.from({ length: store.dineInTableCount ?? 0 }, (_, i) => i + 1);
    if (
      tables.length === 0 ||
      !tables.every((table) => isOpenDineInTable(store.dineInTableCount, table))
    )
      throw badRequestError('tableNumberOutOfRange');

    const wifi = [
      store.ssid && this.t('qrCards.wifiName', lang, { ssid: store.ssid }),
      store.ssid &&
        store.password &&
        this.t('qrCards.wifiPassword', lang, { password: store.password }),
    ].filter((line): line is string => !!line);

    return this.render(
      store.name,
      lang,
      tables.map((table) => ({
        title: this.t('orderTickets.modes.dineIn', lang),
        subtitle: this.t('qrCards.table', lang, { tableNumber: String(table) }),
        url: this.orderUrl(store.slug, ORDER_PAGE_MODES.dineIn, {
          tableNumber: String(table),
          tableToken: dineInTableToken(store.id, store.secret, table),
        }),
        instruction: this.t('qrCards.scanToOrder', lang),
        wifi,
      })),
    );
  }

  async orderMode(
    organizationId: string,
    mode: ModeTokenOrderMode,
    lang: Language,
  ): Promise<Buffer> {
    const store = await this.storeOf(organizationId);
    return this.render(store.name, lang, [
      {
        title: this.t(`orderTickets.modes.${mode}`, lang),
        url: this.orderUrl(store.slug, ORDER_PAGE_MODES[mode], {
          modeToken: orderModeToken(store.id, store.secret, mode),
        }),
        instruction: this.t('qrCards.scanToOrder', lang),
      },
    ]);
  }

  async waitlist(organizationId: string, lang: Language): Promise<Buffer> {
    const store = await this.storeOf(organizationId);
    return this.render(store.name, lang, [
      {
        title: this.t('qrCards.waitlist', lang),
        url: `${this.configService.getOrThrow<string>('NEXT_URL')}/api/organizations/${encodeURIComponent(store.slug)}/waitlist/qr?${new URLSearchParams({ token: waitlistQrToken(store.id, store.secret) })}`,
        instruction: this.t('qrCards.scanToJoinWaitlist', lang),
      },
    ]);
  }

  private t(
    key:
      | `orderTickets.modes.${'counter' | 'dineIn' | 'driveThru'}`
      | `qrCards.${keyof I18nTranslations['common']['qrCards']}`,
    lang: Language,
    args?: Record<string, string>,
  ) {
    return this.i18n.t(`common.${key}`, { lang, args });
  }

  private render(
    storeName: string,
    lang: Language,
    cards: Card[],
  ): Promise<Buffer> {
    const { doc, output } = createPdfDocument('A6', storeName, lang);
    const { width: pageWidth, height: pageHeight } = doc.page;
    const width = pageWidth - MARGIN * 2;
    const { style, layout, draw } = createFontText(doc, lang, (text) =>
      badRequestError('qrCardPdfUnsupportedCharacter', { text }),
    );
    const centered = { width, align: 'center' as const };

    cards.forEach((card, index) => {
      if (index > 0) doc.addPage();

      let y = MARGIN;
      const paragraph = (
        text: string,
        weight: string,
        size: number,
        color: Cmyk,
        spacing = 0,
      ) => {
        style(weight, size, color);
        const textStyle = { ...centered, characterSpacing: size * spacing };
        const { lines, height } = layout(text, textStyle);
        draw(lines, MARGIN, y, textStyle);
        y += height;
      };

      paragraph(storeName, BOLD, px(18), BLUE_GREY, 0.2);
      y += px(4);
      paragraph(PRODUCT_NAME.toUpperCase(), REGULAR, px(9), BLUE_GREY, 0.4);
      y += GAP;
      paragraph(card.title, BOLD, px(24), INK);
      if (card.subtitle) paragraph(card.subtitle, BOLD, px(18), INK);
      y += GAP;

      style(REGULAR, px(12), INK);
      const instruction = layout(card.instruction, centered);
      style(REGULAR, px(11), MUTED);
      const wifi = layout(card.wifi?.join('\n') ?? '', centered);
      const footerHeight =
        instruction.height + (wifi.height > 0 ? mm(3) + wifi.height : 0);

      const qrSize = Math.min(
        QR_MAX_SIZE,
        pageHeight - MARGIN - footerHeight - GAP - y,
      );
      if (qrSize < QR_MIN_SIZE) throw badRequestError('qrCardPdfTooLong');
      this.drawQr(card.url, (pageWidth - qrSize) / 2, y, qrSize, doc);
      y += qrSize + GAP;

      style(REGULAR, px(12), INK);
      draw(instruction.lines, MARGIN, y, centered);
      y += instruction.height + mm(3);
      style(REGULAR, px(11), MUTED);
      draw(wifi.lines, MARGIN, y, centered);
    });

    doc.end();

    return output;
  }

  private drawQr(
    text: string,
    x: number,
    y: number,
    size: number,
    doc: PDFKit.PDFDocument,
  ) {
    const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
    const moduleSize = size / (modules.size + QR_QUIET_MODULES * 2);
    const origin = (index: number) => (index + QR_QUIET_MODULES) * moduleSize;

    for (let row = 0; row < modules.size; row++) {
      let col = 0;
      while (col < modules.size) {
        if (!modules.get(row, col)) {
          col++;
          continue;
        }
        const start = col;
        while (col < modules.size && modules.get(row, col)) col++;
        doc.rect(
          x + origin(start),
          y + origin(row),
          (col - start) * moduleSize,
          moduleSize,
        );
      }
    }
    doc.fillColor(INK).fill();
  }
}
