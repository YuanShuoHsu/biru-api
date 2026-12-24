import type { HttpException } from '@nestjs/common';

import QRCode from 'qrcode';

import { createQrCardSlips } from './qr-card-slip.js';
import type { QrCard } from './qr-cards.service.js';

const TOKEN = 'k3J9sLxQ2vN7bTfYwR8mZcHdPq5uEaGi1oS4tXyVnB0';

const card: QrCard = {
  instruction: '掃描 QR code 開始點餐\n掃描此處可獲得標示資訊',
  subtitle: '桌號 12',
  title: '內用',
  url: `https://www.birucoffee.com/order/dine-in/dayuan?tableNumber=12&tableToken=${TOKEN}`,
  wifi: ['Wi-Fi：Biru Coffee', '密碼：biru2027'],
};

const imageOf = (receipt: string) => {
  const [, width, height, data] =
    /<image width="(\d+)" height="(\d+)">([^<]+)<\/image>/.exec(receipt)!;
  const raster = Buffer.from(data, 'base64');
  const w = Number(width);
  const pixel = (x: number, y: number) =>
    !!(raster[y * (w / 8) + (x >> 3)] & (0x80 >> (x & 7)));

  return {
    height: Number(height),
    isBlank: (y: number) =>
      Array.from({ length: w }, (_, x) => pixel(x, y)).every((black) => !black),
    pixel,
    width: w,
  };
};

const qrOf = (receipt: string, url: string) => {
  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const { height, isBlank, pixel, width } = imageOf(receipt);

  for (let scale = 8; scale >= 4; scale--) {
    const size = modules.size * scale;
    const left = Math.floor((width - size) / 2);

    for (let top = 0; top + size <= height; top++) {
      const matches = Array.from({ length: modules.size ** 2 }).every(
        (_, index) => {
          const row = Math.floor(index / modules.size);
          const col = index % modules.size;

          return (
            pixel(left + col * scale, top + row * scale) ===
            !!modules.get(row, col)
          );
        },
      );
      if (matches)
        return {
          quiet: Array.from({ length: scale * 4 }, (_, offset) => [
            top - 1 - offset,
            top + size + offset,
          ])
            .flat()
            .every(isBlank),
          scale,
          size,
        };
    }
  }

  return null;
};

describe('createQrCardSlips', () => {
  const slipOf = createQrCardSlips('碧露咖啡 大園店', 'zh-TW');

  it('prints one 58 mm wide image and cuts, so the slip is 90 mm long', () => {
    const receipt = slipOf(card);
    const { height, width } = imageOf(receipt);

    expect(width).toBe(416);
    expect(height / 8 + 9.5).toBe(90);
    expect(receipt.match(/<image /g)).toHaveLength(1);
    expect(receipt.endsWith('<cut type="feed"/></epos-print>')).toBe(true);
  });

  it('draws the QR code unscaled with its quiet zone, larger than 3 cm', () => {
    const qr = qrOf(slipOf(card), card.url);

    expect(qr?.quiet).toBe(true);
    expect(qr?.size).toBeGreaterThan(240);
  });

  it.each([
    [
      'en',
      'Biru Coffee',
      'Meow-thru',
      'Scan the QR code to order\nScan here for drink label info\n掃描此處可獲得標示資訊',
    ],
    [
      'ja',
      '碧露コーヒー',
      'ニャンスルー',
      'QRコードを読み取って注文\n飲料の表示情報はこちら\n掃描此處可獲得標示資訊',
    ],
    [
      'ko',
      '비루 커피',
      '냥스루',
      'QR 코드를 스캔해 주문하세요\n여기에서 음료 표시 정보를 확인하세요\n掃描此處可獲得標示資訊',
    ],
    [
      'zh-CN',
      '碧露咖啡',
      '猫速通',
      '扫描二维码开始点餐\n扫描此处可获得标示信息\n掃描此處可獲得標示資訊',
    ],
  ] as const)(
    'draws %s text itself instead of relying on the printer fonts',
    (lang, storeName, title, instruction) => {
      const receipt = createQrCardSlips(
        storeName,
        lang,
      )({ instruction, title, url: card.url });

      expect(receipt.replace(/<image.*<\/image>/, '')).not.toMatch(/>[^<]+</);
      expect(qrOf(receipt, card.url)?.quiet).toBe(true);
    },
  );

  it('still fits a scannable QR code under the longest Wi-Fi password', () => {
    const qr = qrOf(
      slipOf({
        ...card,
        wifi: ['Wi-Fi：碧露咖啡大園店客用', `密碼：${'aW3$'.repeat(16)}`],
      }),
      card.url,
    );

    expect(qr?.quiet).toBe(true);
    expect(qr?.scale).toBeGreaterThanOrEqual(4);
  });

  it('refuses a store name that leaves no room for the QR code', () => {
    const respond = () =>
      createQrCardSlips('碧露咖啡'.repeat(40), 'zh-TW')(card);

    expect(respond).toThrow();
    try {
      respond();
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(400);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'qrCardPdfTooLong',
      });
    }
  });
});
