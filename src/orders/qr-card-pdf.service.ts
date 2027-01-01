import { Injectable } from '@nestjs/common';

import QRCode from 'qrcode';

import { PRODUCT_NAME } from '../common/constants/product.js';
import type { Language } from '../db/schema/enums.js';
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

import { badRequestError } from './order-errors.js';
import { assertDriveThruAvailable } from './drive-thru.js';
import type { ModeTokenOrderMode } from './order-qr-token.js';
import { type QrCard, QrCardsService } from './qr-cards.service.js';

const MARGIN = mm(10);
const GAP = mm(5);
const QR_MAX_SIZE = mm(62);
const QR_MIN_SIZE = mm(30);
// https://github.com/soldair/node-qrcode/blob/v1.5.4/README.md#margin
const QR_QUIET_MODULES = 4;

@Injectable()
export class QrCardPdfService {
  constructor(private readonly qrCardsService: QrCardsService) {}

  async dineInTables(
    organizationId: string,
    tableNumber: number | undefined,
    lang: Language,
  ): Promise<Buffer> {
    const store = await this.qrCardsService.storeOf(organizationId);

    return this.render(
      store.name,
      lang,
      this.qrCardsService
        .tableNumbersOf(store, tableNumber)
        .map((table) => this.qrCardsService.dineInTable(store, table, lang)),
    );
  }

  async orderMode(
    organizationId: string,
    mode: ModeTokenOrderMode,
    lang: Language,
  ): Promise<Buffer> {
    const store = await this.qrCardsService.storeOf(organizationId);
    assertDriveThruAvailable(store, mode);

    return this.render(store.name, lang, [
      this.qrCardsService.orderMode(store, mode, lang),
    ]);
  }

  async waitlist(organizationId: string, lang: Language): Promise<Buffer> {
    const store = await this.qrCardsService.storeOf(organizationId);

    return this.render(store.name, lang, [
      this.qrCardsService.waitlist(store, lang),
    ]);
  }

  private render(
    storeName: string,
    lang: Language,
    cards: QrCard[],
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
