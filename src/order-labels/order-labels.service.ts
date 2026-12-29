import { Inject, Injectable } from '@nestjs/common';

import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  notExists,
  sql,
} from 'drizzle-orm';
import { I18nService } from 'nestjs-i18n';

import {
  type LiteralArgsI18n,
  withLiteralArgs,
} from '../common/utils/i18n-literal-args.js';
import { DEFAULT_LANGUAGE } from '../db/schema/enums.js';
import { orderLabelJob, orderLabelSetting } from '../db/schema/order-labels.js';
import type { Order } from '../db/schema/orders.js';
import { order } from '../db/schema/orders.js';
import { printer } from '../db/schema/printers.js';
import { refund } from '../db/schema/refunds.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import type { I18nTranslations } from '../generated/i18n.generated.js';
import { conflictError, notFoundError } from '../orders/order-errors.js';
import { isOnline } from '../printers/printers.service.js';
import { toPng } from '../printers/receipt-image.js';
import { newPrintJobId } from '../printers/server-direct-print.js';
import { platformTime } from '../reports/report-csv.service.js';

import type {
  LabelSizeDto,
  OrderLabelPreviewDto,
  OrderLabelsDto,
  OrderLabelSettingDto,
} from './dto/order-label.dto.js';
import {
  cropToPrintable,
  drawOrderLabel,
  type LabelContent,
} from './order-label-image.js';
import {
  LABEL_ORDER_MODES,
  labelKeyOf,
  type LabelKey,
  type OrderLabel,
  orderLabelsOf,
} from './order-labels.js';

// 隔太久才印出來，杯子早就交出去了
export const LABEL_PRINT_EXPIRES_MS = 30 * 60 * 1000;

const DEFAULT_SETTING: OrderLabelSettingDto = {
  autoPrint: true,
  heightMm: 30,
  widthMm: 40,
};

const IN_FLIGHT_STATUSES = ['queued', 'sent'] as const;

const isLabelPrintable = and(
  inArray(order.mode, [...LABEL_ORDER_MODES]),
  inArray(order.orderStatus, [
    'OrderProcessing',
    'OrderPickupAvailable',
    'OrderDelivered',
  ]),
  isNotNull(order.firedAt),
  isNull(order.prepaidPlanId),
);

type LabeledOrder = Pick<
  Order,
  'firedAt' | 'id' | 'mode' | 'orderDate' | 'orderNumber' | 'pickupTime'
> & { labels: OrderLabel[] };

export type LabelPrintResult = {
  errorCode?: string;
  id: string;
  /** notStarted 確定沒印出來，會重送；unknown 可能已印出，由店員確認後補印 */
  outcome: 'notStarted' | 'printed' | 'unknown';
};

@Injectable()
export class OrderLabelsService {
  private readonly i18n: LiteralArgsI18n<I18nTranslations>;

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    i18n: I18nService<I18nTranslations>,
  ) {
    this.i18n = withLiteralArgs(i18n);
  }

  async setting(organizationId: string): Promise<OrderLabelSettingDto> {
    const [found] = await this.db
      .select({
        autoPrint: orderLabelSetting.autoPrint,
        heightMm: orderLabelSetting.heightMm,
        widthMm: orderLabelSetting.widthMm,
      })
      .from(orderLabelSetting)
      .where(eq(orderLabelSetting.organizationId, organizationId));

    return found ?? DEFAULT_SETTING;
  }

  async updateSetting(
    organizationId: string,
    { autoPrint, heightMm, widthMm }: OrderLabelSettingDto,
  ): Promise<OrderLabelSettingDto> {
    const set = { autoPrint, heightMm, widthMm };
    await this.db
      .insert(orderLabelSetting)
      .values({ ...set, organizationId })
      .onConflictDoUpdate({
        set: { ...set, updatedAt: new Date() },
        target: orderLabelSetting.organizationId,
      });

    return set;
  }

  preview(size: LabelSizeDto): OrderLabelPreviewDto {
    const content = this.contentOf(
      {
        firedAt: null,
        id: 'preview',
        mode: 'pickup',
        orderDate: new Date('2027-01-01T06:05:00Z'),
        orderNumber: '12',
        pickupTime: new Date('2027-01-01T06:30:00Z'),
      },
      {
        addOns: [],
        count: 3,
        index: 1,
        orderItemId: 'preview',
        part: 0,
        participantNickname: null,
        product: {
          cupSeal: 'film',
          menuItemName: '燕麥拿鐵',
          modifiers: [
            {
              modifierGroupId: 'size',
              modifierGroupName: '容量',
              modifierId: 'large',
              modifierName: '大杯',
              priceAdjustment: null,
            },
          ],
          servingTemperatureLevel: 'LessIce',
          sweetnessLevel: 'HalfSugar',
        },
        unit: 1,
      },
    );
    const png = toPng(drawOrderLabel(content, size));

    return { image: `data:image/png;base64,${png.toString('base64')}` };
  }

  async list(organizationId: string, orderId: string): Promise<OrderLabelsDto> {
    const [[found], printers, jobs] = await Promise.all([
      this.findOrders(organizationId, [orderId]),
      this.findPrinters(organizationId),
      this.db
        .select({
          orderItemId: orderLabelJob.orderItemId,
          part: orderLabelJob.part,
          status: orderLabelJob.status,
          unit: orderLabelJob.unit,
        })
        .from(orderLabelJob)
        .where(
          and(
            eq(orderLabelJob.orderId, orderId),
            eq(orderLabelJob.organizationId, organizationId),
          ),
        )
        .orderBy(asc(orderLabelJob.createdAt)),
    ]);
    const statuses = new Map(jobs.map((job) => [labelKeyOf(job), job.status]));

    return {
      configured: printers.length > 0,
      labels: (found?.labels ?? []).map((label) => ({
        count: label.count,
        details: this.detailsOf(label),
        index: label.index,
        name: label.product.menuItemName,
        orderItemId: label.orderItemId,
        part: label.part,
        status: statuses.get(labelKeyOf(label)) ?? null,
        unit: label.unit,
      })),
      online: printers.some(isOnline),
    };
  }

  async reprint(
    organizationId: string,
    orderId: string,
    keys?: LabelKey[],
  ): Promise<void> {
    const [found] = await this.findOrders(organizationId, [orderId]);
    if (!found) throw conflictError('orderLabelsNotPrintable');

    const wanted = keys && new Set(keys.map(labelKeyOf));
    const labels = found.labels.filter(
      (label) => !wanted || wanted.has(labelKeyOf(label)),
    );
    if (!labels.length || (wanted && labels.length < wanted.size))
      throw notFoundError('orderItemNotFound');

    const printers = await this.findPrinters(organizationId);
    if (!printers.length) throw conflictError('labelPrinterNotConfigured');
    if (!printers.some(isOnline)) throw conflictError('labelPrinterOffline');

    // 正本還沒排進來就補印的話，之後正本排進來會多印一張
    await this.enqueueFired(organizationId);

    const inFlight = new Set(
      (
        await this.db
          .select()
          .from(orderLabelJob)
          .where(
            and(
              eq(orderLabelJob.orderId, orderId),
              inArray(orderLabelJob.status, [...IN_FLIGHT_STATUSES]),
            ),
          )
      ).map(labelKeyOf),
    );
    const missing = labels.filter((label) => !inFlight.has(labelKeyOf(label)));
    if (!missing.length) return;

    await this.db
      .insert(orderLabelJob)
      .values(
        missing.map(({ orderItemId, part, unit }) => ({
          copy: 'reprint' as const,
          createdAt: new Date(),
          id: newPrintJobId(),
          orderId,
          orderItemId,
          organizationId,
          part,
          unit,
        })),
      )
      .onConflictDoNothing();
  }

  /** 下一張要印的杯貼；只查看，標籤機來拿圖時才用 take 記為送出 */
  async next(organizationId: string): Promise<string | null> {
    const now = Date.now();
    await this.enqueueFired(organizationId);
    await this.db
      .update(orderLabelJob)
      .set({ finishedAt: new Date(now), status: 'cancelled' })
      .where(
        and(
          eq(orderLabelJob.organizationId, organizationId),
          eq(orderLabelJob.status, 'queued'),
          lt(orderLabelJob.createdAt, new Date(now - LABEL_PRINT_EXPIRES_MS)),
        ),
      );

    const queued = await this.db
      .select()
      .from(orderLabelJob)
      .where(
        and(
          eq(orderLabelJob.organizationId, organizationId),
          eq(orderLabelJob.status, 'queued'),
        ),
      )
      .orderBy(asc(orderLabelJob.createdAt), asc(orderLabelJob.orderId));
    if (!queued.length) return null;

    const orderIds = [...new Set(queued.map(({ orderId }) => orderId))];
    const orders = await this.findOrders(organizationId, orderIds);
    const jobIds = new Map(queued.map((job) => [labelKeyOf(job), job.id]));

    for (const orderId of orderIds)
      for (const label of orders.find(({ id }) => id === orderId)?.labels ??
        []) {
        const id = jobIds.get(labelKeyOf(label));
        if (id) return id;
      }

    return null;
  }

  /** 標籤機來拿圖：記為送出並畫成圖；同一張還沒回報前可以重拿，已不必印的回傳 null */
  async take(
    organizationId: string,
    id: string,
    dotsPerMm: number,
  ): Promise<Buffer | null> {
    const takeable = and(
      eq(orderLabelJob.id, id),
      eq(orderLabelJob.organizationId, organizationId),
      inArray(orderLabelJob.status, [...IN_FLIGHT_STATUSES]),
    );
    const [job] = await this.db.select().from(orderLabelJob).where(takeable);
    if (!job) return null;

    const [[found], size] = await Promise.all([
      this.findOrders(organizationId, [job.orderId]),
      this.setting(organizationId),
    ]);
    const label = found?.labels.find(
      (candidate) => labelKeyOf(candidate) === labelKeyOf(job),
    );
    if (!label) return null;

    const png = toPng(
      cropToPrintable(
        drawOrderLabel(this.contentOf(found, label), size, dotsPerMm),
        size,
        dotsPerMm,
      ),
    );
    const sent = await this.db
      .update(orderLabelJob)
      .set({ errorCode: null, sentAt: new Date(), status: 'sent' })
      .where(takeable)
      .returning({ id: orderLabelJob.id });

    return sent.length ? png : null;
  }

  async report(
    organizationId: string,
    { errorCode, id, outcome }: LabelPrintResult,
  ): Promise<void> {
    await this.db
      .update(orderLabelJob)
      .set(
        outcome === 'printed'
          ? { errorCode: null, finishedAt: new Date(), status: 'printed' }
          : outcome === 'notStarted'
            ? { errorCode, sentAt: null, status: 'queued' }
            : { errorCode, status: 'unknown' },
      )
      .where(
        and(
          eq(orderLabelJob.id, id),
          eq(orderLabelJob.organizationId, organizationId),
          inArray(
            orderLabelJob.status,
            // 結果不明的不能退回佇列，店員可能已經補印
            outcome === 'printed' ? ['queued', 'sent', 'unknown'] : ['sent'],
          ),
        ),
      );
  }

  // 由標籤機來取單時排入，不靠開火事件：伺服器重啟或標籤機斷線期間開火的也不會漏
  private async enqueueFired(organizationId: string): Promise<void> {
    if (!(await this.setting(organizationId)).autoPrint) return;

    const unlabeled = await this.db
      .select({ id: order.id })
      .from(order)
      .where(
        and(
          eq(order.sellerId, organizationId),
          eq(order.orderStatus, 'OrderProcessing'),
          isLabelPrintable,
          gte(order.firedAt, new Date(Date.now() - LABEL_PRINT_EXPIRES_MS)),
          notExists(
            this.db
              .select({ id: orderLabelJob.id })
              .from(orderLabelJob)
              .where(
                and(
                  eq(orderLabelJob.orderId, order.id),
                  eq(orderLabelJob.copy, 'original'),
                  gte(orderLabelJob.createdAt, order.firedAt),
                ),
              ),
          ),
        ),
      );
    if (!unlabeled.length) return;

    const orders = await this.findOrders(
      organizationId,
      unlabeled.map(({ id }) => id),
    );
    const jobs = orders.flatMap(({ firedAt, id: orderId, labels }) =>
      labels.map(({ orderItemId, part, unit }) => ({
        copy: 'original' as const,
        createdAt: firedAt!,
        id: newPrintJobId(),
        orderId,
        orderItemId,
        organizationId,
        part,
        unit,
      })),
    );
    if (!jobs.length) return;

    // 退回待付款後重新收款的訂單會再開火一次：印過的不重印，沒印到就過期的重新排入
    await this.db
      .insert(orderLabelJob)
      .values(jobs)
      .onConflictDoUpdate({
        set: {
          createdAt: sql`excluded.created_at`,
          finishedAt: sql`case when ${orderLabelJob.status} = 'cancelled' then null else ${orderLabelJob.finishedAt} end`,
          status: sql`case when ${orderLabelJob.status} = 'cancelled' then 'queued'::print_job_status else ${orderLabelJob.status} end`,
        },
        setWhere: sql`${orderLabelJob.createdAt} < excluded.created_at`,
        target: [
          orderLabelJob.orderItemId,
          orderLabelJob.part,
          orderLabelJob.unit,
        ],
        targetWhere: sql`${orderLabelJob.copy} = 'original'`,
      });
  }

  private findPrinters(organizationId: string) {
    return this.db.query.printer.findMany({
      columns: { lastSeenAt: true, pollGapsMs: true },
      where: and(
        eq(printer.organizationId, organizationId),
        eq(printer.purpose, 'label'),
      ),
    });
  }

  private async findOrders(
    organizationId: string,
    orderIds: string[],
  ): Promise<LabeledOrder[]> {
    const [orders, refunds] = await Promise.all([
      this.db.query.order.findMany({
        where: and(
          inArray(order.id, orderIds),
          eq(order.sellerId, organizationId),
          isLabelPrintable,
        ),
        with: { items: true },
      }),
      this.db
        .select({
          items: refund.items,
          orderId: refund.orderId,
          scope: refund.scope,
        })
        .from(refund)
        .where(inArray(refund.orderId, orderIds)),
    ]);

    return orders.map(({ items, ...found }) => ({
      ...found,
      labels: orderLabelsOf(
        items,
        refunds.filter(({ orderId }) => orderId === found.id),
      ),
    }));
  }

  private detailsOf({ addOns, product }: OrderLabel): string[] {
    const lang = DEFAULT_LANGUAGE;
    const describe = ({
      cupSeal,
      modifiers,
      servingTemperatureLevel,
      sweetnessLevel,
    }: OrderLabel['product']) => [
      servingTemperatureLevel &&
        this.i18n.t(
          `common.orderDetails.servingTemperatureLevels.${servingTemperatureLevel}`,
          { lang },
        ),
      sweetnessLevel &&
        this.i18n.t(`common.orderDetails.sweetnessLevels.${sweetnessLevel}`, {
          lang,
        }),
      ...(modifiers ?? []).map(({ modifierName }) => modifierName),
      // 客人自己選的封口已經在上面的選項裡
      cupSeal && !modifiers?.some((modifier) => modifier.cupSeal)
        ? this.i18n.t(`common.orderLabels.cupSeals.${cupSeal}`, { lang })
        : null,
    ];

    return [
      ...describe(product),
      ...addOns.flatMap((addOn) => [
        `+ ${addOn.menuItemName}`,
        ...describe(addOn),
      ]),
    ].filter((detail): detail is string => !!detail);
  }

  private contentOf(
    found: Omit<LabeledOrder, 'labels'>,
    label: OrderLabel,
  ): LabelContent {
    const lang = DEFAULT_LANGUAGE;
    const timeOf = (date: Date) => platformTime(date)?.slice(11, 16) ?? '';

    return {
      badge: label.product.modifiers?.some(
        ({ customerProvidedCup }) => customerProvidedCup,
      )
        ? this.i18n.t('common.orderLabels.ownCup', { lang })
        : '',
      details: this.detailsOf(label),
      footer: platformTime(found.orderDate)?.slice(5, 16) ?? '',
      mode: [
        this.i18n.t(`common.orderModes.${found.mode}`, { lang }),
        found.pickupTime &&
          this.i18n.t('common.orderLabels.pickupTime', {
            args: { time: timeOf(found.pickupTime) },
            lang,
          }),
      ]
        .filter(Boolean)
        .join(' '),
      name: label.product.menuItemName,
      nickname: label.participantNickname ?? '',
      orderNumber: found.orderNumber,
      sequence: `${label.index}/${label.count}`,
    };
  }
}
