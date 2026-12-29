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
  drawOrderLabel,
  type LabelContent,
  type LabelSize,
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

export type LabelPrintEntry = { id: string; png: Buffer; size: LabelSize };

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
    const png = this.render(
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
      size,
    );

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

  /**
   * 取出接下來要印的杯貼並記為已送出。
   * 標籤機上一批印完或確定失敗後才能再呼叫：還在 sent 的會視為等不到結果。
   */
  async claim(
    organizationId: string,
    limit: number,
  ): Promise<LabelPrintEntry[]> {
    const now = new Date();
    const inOrganization = eq(orderLabelJob.organizationId, organizationId);

    await this.db
      .update(orderLabelJob)
      .set({ status: 'unknown' })
      .where(and(inOrganization, eq(orderLabelJob.status, 'sent')));
    await this.enqueueFired(organizationId);
    await this.db
      .update(orderLabelJob)
      .set({ finishedAt: now, status: 'cancelled' })
      .where(
        and(
          inOrganization,
          eq(orderLabelJob.status, 'queued'),
          lt(
            orderLabelJob.createdAt,
            new Date(now.getTime() - LABEL_PRINT_EXPIRES_MS),
          ),
        ),
      );

    const queued = await this.db
      .select()
      .from(orderLabelJob)
      .where(and(inOrganization, eq(orderLabelJob.status, 'queued')))
      .orderBy(asc(orderLabelJob.createdAt), asc(orderLabelJob.orderId));
    if (!queued.length) return [];

    const [orders, size] = await Promise.all([
      this.findOrders(organizationId, [
        ...new Set(queued.map(({ orderId }) => orderId)),
      ]),
      this.setting(organizationId),
    ]);
    const jobIds = new Map(queued.map((job) => [labelKeyOf(job), job.id]));
    const orderIds = [...new Set(queued.map(({ orderId }) => orderId))];
    const next = orderIds
      .flatMap((orderId) => orders.filter(({ id }) => id === orderId))
      .flatMap((found) =>
        found.labels.flatMap((label) => {
          const id = jobIds.get(labelKeyOf(label));
          return id ? { found, id, label } : [];
        }),
      )
      .slice(0, limit);
    if (!next.length) return [];

    const entries = next.map(({ found, id, label }) => ({
      id,
      png: this.render(found, label, size),
      size: { heightMm: size.heightMm, widthMm: size.widthMm },
    }));

    const claimed = await this.db
      .update(orderLabelJob)
      .set({ errorCode: null, sentAt: now, status: 'sent' })
      .where(
        and(
          inArray(
            orderLabelJob.id,
            entries.map(({ id }) => id),
          ),
          eq(orderLabelJob.status, 'queued'),
        ),
      )
      .returning({ id: orderLabelJob.id });
    const claimedIds = new Set(claimed.map(({ id }) => id));

    return entries.filter(({ id }) => claimedIds.has(id));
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
            outcome === 'printed' ? ['sent', 'unknown'] : ['sent'],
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

  private render(
    found: Omit<LabeledOrder, 'labels'>,
    label: OrderLabel,
    size: LabelSize,
  ): Buffer {
    return toPng(drawOrderLabel(this.contentOf(found, label), size));
  }
}
