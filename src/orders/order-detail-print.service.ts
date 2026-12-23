import { and, eq, inArray, lt } from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import { isConfirmedRefund } from './counted-orders.js';
import { buildOrderDetailReceipt } from './order-detail-receipt.js';
import { conflictError, notFoundError } from './order-errors.js';
import { isOrderDetailPrintable } from './order-transitions.js';

import { Inject, Injectable } from '@nestjs/common';

import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { roundMoney } from '../common/utils/money.js';
import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import { orderDetailPrintJob } from '../db/schema/order-detail-prints.js';
import type {
  Order,
  OrderItem,
  OrderItemAddOnSnapshot,
} from '../db/schema/orders.js';
import { order } from '../db/schema/orders.js';
import {
  type Printer,
  printer as printerTable,
} from '../db/schema/printers.js';
import type { Refund } from '../db/schema/refunds.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import {
  isOnline,
  type PrintJobSource,
  PrintersService,
} from '../printers/printers.service.js';
import {
  newPrintJobId,
  NOT_STARTED_ERROR_CODES,
  type PrintEntry,
  type PrintResult,
} from '../printers/server-direct-print.js';
import { platformTime } from '../reports/report-csv.service.js';

// 客人在現場等，隔太久才印出來已經沒人要拿
export const ORDER_DETAIL_PRINT_EXPIRES_MS = 5 * 60 * 1000;

const withPrice = (name: string, price: number): string =>
  price ? `${name} ${price > 0 ? '+' : ''}${price}` : name;

// 套餐選項的 unitPrice 已含客製，客製另外逐項印
const basePriceOf = ({
  comboGroupId,
  modifiers,
  unitPrice,
}: OrderItemAddOnSnapshot): number =>
  comboGroupId
    ? roundMoney(
        (modifiers ?? []).reduce(
          (price, { priceAdjustment }) => price - Number(priceAdjustment ?? 0),
          Number(unitPrice),
        ),
      )
    : Number(unitPrice);

type PrintableOrder = Order & { items: OrderItem[]; seller: { name: string } };

@Injectable()
export class OrderDetailPrintService implements PrintJobSource {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
    private readonly printersService: PrintersService,
  ) {
    this.i18n = withLiteralArgs(i18n);
    printersService.registerSource('invoice', this);
  }

  async enqueue(organizationSlug: string, orderId: string): Promise<void> {
    const organizationId =
      await this.printersService.findOrganizationId(organizationSlug);

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, organizationId)),
      columns: { orderStatus: true },
    });
    if (!found) throw notFoundError('orderNotFound');
    if (!isOrderDetailPrintable(found.orderStatus))
      throw conflictError('orderDetailNotPrintable');

    const printer = await this.db.query.printer.findFirst({
      where: and(
        eq(printerTable.organizationId, organizationId),
        eq(printerTable.purpose, 'invoice'),
      ),
    });
    if (!printer) throw conflictError('invoicePrinterNotConfigured');
    if (!isOnline(printer)) throw conflictError('invoicePrinterOffline');

    const createdAt = new Date();
    await this.db
      .insert(orderDetailPrintJob)
      .values({ createdAt, id: newPrintJobId(), orderId, organizationId })
      .onConflictDoUpdate({
        set: { createdAt },
        target: orderDetailPrintJob.orderId,
        targetWhere: inArray(orderDetailPrintJob.status, ['queued', 'sent']),
      });
  }

  private describe({
    modifiers,
    servingTemperatureLevel,
    sweetnessLevel,
  }: Pick<
    OrderItem | OrderItemAddOnSnapshot,
    'modifiers' | 'servingTemperatureLevel' | 'sweetnessLevel'
  >): string[] {
    return [
      servingTemperatureLevel
        ? this.i18n.t(
            `common.orderDetails.servingTemperatureLevels.${servingTemperatureLevel}`,
            { lang: DEFAULT_LANGUAGE },
          )
        : null,
      sweetnessLevel
        ? this.i18n.t(`common.orderDetails.sweetnessLevels.${sweetnessLevel}`, {
            lang: DEFAULT_LANGUAGE,
          })
        : null,
      ...(modifiers ?? []).map(({ modifierName, priceAdjustment }) =>
        withPrice(modifierName, Number(priceAdjustment ?? 0)),
      ),
    ].filter((detail): detail is string => !!detail);
  }

  private render(
    found: PrintableOrder,
    refunds: Pick<Refund, 'amount' | 'items'>[],
  ): string {
    const lang = DEFAULT_LANGUAGE;
    const total = Number(found.total);
    const ownCupDiscount = Number(found.ownCupDiscount ?? 0);
    const discount = Number(found.discount ?? 0) - ownCupDiscount;
    const refunded = refunds.reduce(
      (sum, { amount }) => sum + Number(amount),
      0,
    );
    const refundedQuantityOf = (orderItemId: string) =>
      refunds
        .flatMap(({ items }) => items ?? [])
        .filter((item) => item.orderItemId === orderItemId)
        .reduce((sum, { quantity }) => sum + quantity, 0);

    return buildOrderDetailReceipt({
      headerRows: [
        [
          this.i18n.t('common.orderDetails.orderNumber', {
            args: { orderNumber: found.orderNumber },
            lang,
          }),
          found.tableNumber
            ? this.i18n.t('common.orderDetails.tableNumber', {
                args: { tableNumber: found.tableNumber },
                lang,
              })
            : '',
        ],
        [
          platformTime(found.paymentDate ?? found.orderDate) ?? '',
          this.i18n.t(`common.reports.paymentMethods.${found.paymentMethod}`, {
            lang,
          }),
        ],
      ],
      items: found.items.map((item) => {
        const quantity = refundedQuantityOf(item.id);

        return {
          details: [
            item.prepaidUnitPrice
              ? this.i18n.t('common.orderDetails.prepaid', { lang })
              : '',
            this.describe(item).join(' / '),
            ...(item.addOns ?? []).map((addOn) =>
              [
                `+ ${withPrice(addOn.menuItemName, basePriceOf(addOn))}`,
                ...this.describe(addOn),
              ].join(' / '),
            ),
            quantity
              ? this.i18n.t('common.orderDetails.refundedQuantity', {
                  args: { quantity },
                  lang,
                })
              : '',
          ].filter(Boolean),
          name: item.menuItemName,
          quantity: item.orderQuantity,
          unitPrice: Number(item.unitPrice),
        };
      }),
      notInvoice: this.i18n.t('common.orderDetails.notInvoice', { lang }),
      storeName: found.seller.name,
      title: this.i18n.t('common.orderDetails.title', { lang }),
      totals: [
        ...(discount
          ? [
              [
                this.i18n.t('common.orderDetails.discount', { lang }),
                -discount,
              ] satisfies [string, number],
            ]
          : []),
        ...(ownCupDiscount
          ? [
              [
                this.i18n.t('common.orderDetails.ownCupDiscount', { lang }),
                -ownCupDiscount,
              ] satisfies [string, number],
            ]
          : []),
        [this.i18n.t('common.orderDetails.total', { lang }), total],
        ...(refunded
          ? [
              [
                this.i18n.t('common.orderDetails.refunded', { lang }),
                -refunded,
              ] satisfies [string, number],
              [
                this.i18n.t('common.orderDetails.totalAfterRefund', { lang }),
                total - refunded,
              ] satisfies [string, number],
            ]
          : []),
      ],
    });
  }

  async poll({ organizationId }: Printer): Promise<PrintEntry[]> {
    const now = new Date();

    // 印表機回報完上一批才會再來拉，上一批還在 sent 就等不到結果了
    await this.db
      .update(orderDetailPrintJob)
      .set({ status: 'unknown' })
      .where(
        and(
          eq(orderDetailPrintJob.organizationId, organizationId),
          eq(orderDetailPrintJob.status, 'sent'),
        ),
      );
    await this.db
      .update(orderDetailPrintJob)
      .set({ finishedAt: now, status: 'cancelled' })
      .where(
        and(
          eq(orderDetailPrintJob.organizationId, organizationId),
          eq(orderDetailPrintJob.status, 'queued'),
          lt(
            orderDetailPrintJob.createdAt,
            new Date(now.getTime() - ORDER_DETAIL_PRINT_EXPIRES_MS),
          ),
        ),
      );

    const jobs = await this.db
      .update(orderDetailPrintJob)
      .set({ errorCode: null, sentAt: now, status: 'sent' })
      .where(
        and(
          eq(orderDetailPrintJob.organizationId, organizationId),
          eq(orderDetailPrintJob.status, 'queued'),
        ),
      )
      .returning({
        id: orderDetailPrintJob.id,
        orderId: orderDetailPrintJob.orderId,
      });
    if (!jobs.length) return [];

    const orderIds = jobs.map(({ orderId }) => orderId);
    const [orders, refunds] = await Promise.all([
      this.db.query.order.findMany({
        where: inArray(order.id, orderIds),
        with: { items: true, seller: { columns: { name: true } } },
      }),
      this.db
        .select({
          amount: refund.amount,
          items: refund.items,
          orderId: refund.orderId,
        })
        .from(refund)
        .where(and(inArray(refund.orderId, orderIds), isConfirmedRefund)),
    ]);

    return jobs.flatMap(({ id, orderId }) => {
      const found = orders.find((candidate) => candidate.id === orderId);

      return found
        ? [
            {
              id,
              receipt: this.render(
                found,
                refunds.filter((candidate) => candidate.orderId === orderId),
              ),
            },
          ]
        : [];
    });
  }

  async report(
    { organizationId }: Printer,
    results: PrintResult[],
  ): Promise<PrintResult[]> {
    const unhandled: PrintResult[] = [];

    for (const result of results) {
      const { code, printJobId, success } = result;

      const updated = await this.db
        .update(orderDetailPrintJob)
        .set(
          success
            ? { errorCode: null, finishedAt: new Date(), status: 'printed' }
            : NOT_STARTED_ERROR_CODES.has(code)
              ? { errorCode: code, sentAt: null, status: 'queued' }
              : { errorCode: code || null, status: 'unknown' },
        )
        .where(
          and(
            eq(orderDetailPrintJob.id, printJobId),
            eq(orderDetailPrintJob.organizationId, organizationId),
            inArray(
              orderDetailPrintJob.status,
              // 結果不明的不能退回佇列，同一張訂單可能已有另一張在途
              success ? ['sent', 'unknown'] : ['sent'],
            ),
          ),
        )
        .returning({ id: orderDetailPrintJob.id });

      if (!updated.length) unhandled.push(result);
    }

    return unhandled;
  }
}
