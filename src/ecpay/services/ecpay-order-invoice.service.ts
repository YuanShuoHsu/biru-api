import { randomUUID } from 'crypto';

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
} from 'drizzle-orm';

import type { IssueInvoiceEcpayDecryptedRequestDto } from '../dto/issue-invoice-ecpay.dto.js';
import {
  IssueInvoiceEcpayCarrierType,
  IssueInvoiceEcpayDonation,
  IssueInvoiceEcpayInvType,
  IssueInvoiceEcpayPrint,
  IssueInvoiceEcpayTaxType,
  IssueInvoiceEcpayVatType,
} from '../dto/issue-invoice-ecpay.dto.js';
import { OrderInvoicePrintDto } from '../dto/order-invoice-print.dto.js';
import { OrderInvoiceVerificationDto } from '../dto/order-invoice-verification.dto.js';
import { VoidInvoiceDto } from '../dto/void-invoice.dto.js';
import type { VoidedInvoiceDto } from '../dto/voided-invoice.dto.js';

import type { PrintCopy } from '../../db/schema/printers.js';

import { CRON_ENABLED } from '../../common/constants/cron.js';
import {
  activeDeemedSaleInvoiceOf,
  isPrintable,
  type PrintableInvoice,
  toActiveInvoice,
  toInvoiceBuyer,
  toPrintJobDto,
} from '../../common/utils/invoices.js';

import {
  EcpayRejectedError,
  fromEcpayDateTime,
  ITEM_WORD,
  QUERY_INTERVAL_MS,
  sleep,
  toGetIssueQuery,
  toInvoiceDateText,
} from '../utils/ecpay.js';
import {
  invoiceContactProblem,
  toLocalPhoneNumber,
} from '../utils/invoice-contact.js';
import {
  earliestVoidableInvoiceDate,
  lineAmountCents,
} from '../utils/refund-plan.js';
import {
  badRequestError,
  conflictError,
  internalServerError,
  invoiceStatusText,
  notFoundError as invoiceNotFoundError,
} from '../invoice-errors.js';

import { EcpayGetIssueInvoiceService } from './ecpay-get-issue-invoice.service.js';
import { EcpayInvalidInvoiceService } from './ecpay-invalid-invoice.service.js';
import {
  EcpayInvoiceMerchantService,
  type InvoiceMerchant,
} from './ecpay-invoice-merchant.service.js';
import { EcpayInvoicePrintService } from './ecpay-invoice-print.service.js';
import {
  EcpayInvoiceNotIssuedError,
  EcpayIssueInvoiceService,
} from './ecpay-issue-invoice.service.js';
import { InvoicePrinterService } from './invoice-printer.service.js';

import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';

import type { Invoice } from '../../db/schema/invoices.js';
import { invoice } from '../../db/schema/invoices.js';
import {
  isCheckoutPaymentMethod,
  order,
  type OrderCustomerSnapshot,
  type OrderItem,
  type PaymentMethod,
} from '../../db/schema/orders.js';
import { organization } from '../../db/schema/organizations.js';
import { refund } from '../../db/schema/refunds.js';
import { user } from '../../db/schema/users.js';
import type { DrizzleDB } from '../../drizzle/drizzle.module.js';
import { DRIZZLE } from '../../drizzle/drizzle.module.js';

import {
  INVOICE_ISSUE_FAILED_EVENT,
  type InvoiceIssueFailedEvent,
} from '../../events/invoice-issue-failed.event.js';
import {
  ORDER_UPDATED_EVENT,
  type OrderUpdatedEvent,
} from '../../events/order-updated.event.js';
import type { OrderPaidEvent } from '../../events/order-paid.event.js';
import { ORDER_PAID_EVENT } from '../../events/order-paid.event.js';
import {
  COUNTED_ORDER_STATUSES,
  isConfirmedRefund,
  isCountedOrder,
} from '../../orders/counted-orders.js';
import { getOrganizationIdBySlug } from '../../common/utils/organizations.js';
import { notFoundError } from '../../orders/order-errors.js';
import { deemedSaleOf } from '../../orders/staff-meals.js';
import type { PrintJobDto } from '../../printers/dto/printer.dto.js';

type IssuePayload = Omit<
  IssueInvoiceEcpayDecryptedRequestDto,
  'MerchantID' | 'RelateNumber'
>;

const CARRIER_TYPE: Record<
  NonNullable<Invoice['carrierType']>,
  IssueInvoiceEcpayCarrierType
> = {
  certificate: IssueInvoiceEcpayCarrierType.Citizen,
  individual: IssueInvoiceEcpayCarrierType.EcpayCarrier,
  mobile: IssueInvoiceEcpayCarrierType.MobileBarcode,
};

// 外送平台給的是轉接號碼或不給電話，綠界又必填信箱或電話，改填門市電話
const withInvoiceContact = <
  TOrder extends {
    customer: OrderCustomerSnapshot;
    paymentMethod: PaymentMethod;
    seller: { telephone: string | null };
  },
>(
  found: TOrder,
): TOrder =>
  isCheckoutPaymentMethod(found.paymentMethod)
    ? found
    : {
        ...found,
        customer: { ...found.customer, telephone: found.seller.telephone },
      };

type SellerAddress = {
  addressLocality: string | null;
  addressRegion: string | null;
  extendedAddress: string | null;
  postalCode: string | null;
  streetAddress: string | null;
};

const toAddressText = (seller: SellerAddress): string | undefined =>
  [
    seller.postalCode,
    seller.addressRegion,
    seller.addressLocality,
    seller.streetAddress,
    seller.extendedAddress,
  ]
    .filter(Boolean)
    .join('') || undefined;

const isRejected = (
  error: unknown,
): error is BadGatewayException | EcpayInvoiceNotIssuedError =>
  error instanceof BadGatewayException ||
  error instanceof EcpayInvoiceNotIssuedError;

const isMerchantMissing = (error: unknown) =>
  error instanceof BadRequestException;

const INVOICE_NOT_FOUND_CODE = 2;

const RELATE_NUMBER_USED_CODE = 5070357;

const isNotFound = (error: unknown) =>
  error instanceof EcpayRejectedError && error.code === INVOICE_NOT_FOUND_CODE;

const RETRY_DELAY_MS = 10 * 60 * 1000;

const RETRY_BATCH_SIZE = 20;

@Injectable()
export class EcpayOrderInvoiceService {
  private readonly logger = new Logger(EcpayOrderInvoiceService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly ecpayIssueInvoiceService: EcpayIssueInvoiceService,
    private readonly ecpayInvoicePrintService: EcpayInvoicePrintService,
    private readonly ecpayGetIssueInvoiceService: EcpayGetIssueInvoiceService,
    private readonly ecpayInvalidInvoiceService: EcpayInvalidInvoiceService,
    private readonly invoicePrinterService: InvoicePrinterService,
    private readonly eventEmitter: EventEmitter2,
    private readonly ecpayInvoiceMerchantService: EcpayInvoiceMerchantService,
  ) {}

  private emitOrderUpdated(organizationId: string, orderId: string) {
    this.eventEmitter.emit(ORDER_UPDATED_EVENT, {
      orderId,
      organizationId,
    } satisfies OrderUpdatedEvent);
  }

  private emitIssueFailed(
    orderId: string,
    previousAttemptAt: Date | null,
    error: unknown,
  ) {
    this.eventEmitter.emit(INVOICE_ISSUE_FAILED_EVENT, {
      orderId,
      merchantMissing: isMerchantMissing(error),
      previousAttemptAt,
      rejection: isRejected(error) ? error.message : null,
    } satisfies InvoiceIssueFailedEvent);
  }

  @OnEvent(ORDER_PAID_EVENT, { async: true })
  async handleOrderPaid({ orderId }: OrderPaidEvent): Promise<void> {
    const pending = await this.db
      .select({ deemedSaleAmount: invoice.deemedSaleAmount })
      .from(invoice)
      .where(and(eq(invoice.orderId, orderId), eq(invoice.status, 'pending')));

    for (const { deemedSaleAmount } of pending)
      await this.issueQuietly(orderId, {
        isDeemedSale: deemedSaleAmount !== null,
      });
  }

  @Cron(CronExpression.EVERY_10_MINUTES, { disabled: !CRON_ENABLED })
  async retryPendingInvoices(): Promise<void> {
    const staleBefore = new Date(Date.now() - RETRY_DELAY_MS);

    await this.reconcileIssuingInvoices(staleBefore);

    const candidates = await this.db
      .select({
        contactProblem: invoiceContactProblem,
        deemedSaleAmount: invoice.deemedSaleAmount,
        id: invoice.id,
        orderId: invoice.orderId,
        relateNumber: invoice.relateNumber,
        updatedAt: invoice.updatedAt,
      })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .innerJoin(organization, eq(organization.id, order.sellerId))
      .where(
        and(
          eq(invoice.status, 'pending'),
          lt(invoice.updatedAt, staleBefore),
          isNotNull(order.paymentDate),
          isCountedOrder,
          ne(order.orderStatus, 'OrderReturned'),
        ),
      )
      .orderBy(asc(invoice.updatedAt))
      .limit(RETRY_BATCH_SIZE);

    const blocked = candidates.filter(({ contactProblem }) => contactProblem);
    for (const { contactProblem, id, orderId, updatedAt } of blocked) {
      await this.db
        .update(invoice)
        .set({ updatedAt: new Date() })
        .where(and(eq(invoice.id, id), eq(invoice.status, 'pending')));

      this.emitIssueFailed(
        orderId,
        updatedAt,
        new BadGatewayException(contactProblem),
      );
    }

    const issuable = candidates.filter(({ contactProblem }) => !contactProblem);
    for (const [
      index,
      { deemedSaleAmount, orderId, relateNumber, updatedAt },
    ] of issuable.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      await this.issueQuietly(orderId, {
        isDeemedSale: deemedSaleAmount !== null,
        previousAttemptAt: relateNumber ? updatedAt : null,
      });
    }
  }

  private async reconcileIssuingInvoices(staleBefore: Date): Promise<void> {
    const stuck = await this.db
      .select({
        deemedSaleAmount: invoice.deemedSaleAmount,
        id: invoice.id,
        merchantId: invoice.merchantId,
        orderId: invoice.orderId,
        organizationId: order.sellerId,
        relateNumber: invoice.relateNumber,
        updatedAt: invoice.updatedAt,
      })
      .from(invoice)
      .innerJoin(order, eq(order.id, invoice.orderId))
      .where(
        and(
          eq(invoice.status, 'issuing'),
          lt(invoice.updatedAt, staleBefore),
          isNotNull(invoice.relateNumber),
        ),
      )
      .orderBy(asc(invoice.updatedAt))
      .limit(RETRY_BATCH_SIZE);

    for (const [
      index,
      {
        deemedSaleAmount,
        id,
        merchantId,
        orderId,
        organizationId,
        relateNumber,
        updatedAt,
      },
    ] of stuck.entries()) {
      if (index > 0) await sleep(QUERY_INTERVAL_MS);

      try {
        const result = await this.ecpayGetIssueInvoiceService.getIssue(
          await this.ecpayInvoiceMerchantService.get(merchantId),
          { RelateNumber: relateNumber! },
        );

        const [updated] = await this.db
          .update(invoice)
          .set({
            invoiceDate: fromEcpayDateTime(result.IIS_Create_Date),
            invoiceNumber: result.IIS_Number,
            paymentStatus: 'PaymentComplete',
            randomNumber: result.IIS_Random_Number,
            status: 'issued',
            // 補開前又退了一部分時，綠界上的金額才是實際開出的金額
            ...(deemedSaleAmount !== null && {
              deemedSaleAmount: String(result.IIS_Sales_Amount),
            }),
          })
          .where(eq(invoice.id, id))
          .returning();

        this.emitOrderUpdated(organizationId, orderId);

        if (isPrintable(updated)) await this.enqueueOriginalQuietly(id);

        this.logger.warn(
          `發票 ${id} 在綠界已開立但本機未記錄，已補上 ${result.IIS_Number}`,
        );
      } catch (error) {
        if (isNotFound(error)) {
          // 不動 updatedAt，同一輪接著補開
          await this.db
            .update(invoice)
            .set({ status: 'pending', updatedAt })
            .where(
              and(
                eq(invoice.id, id),
                eq(invoice.status, 'issuing'),
                eq(invoice.updatedAt, updatedAt),
              ),
            );

          this.logger.warn(
            `發票 ${id} 在綠界查無資料，以同一組 RelateNumber 重新開立`,
          );
          continue;
        }

        this.logger.error(
          `發票 ${id} 查證失敗，維持開立中，下一輪再查`,
          error instanceof Error ? error.stack : String(error),
        );

        await this.db
          .update(invoice)
          .set({ updatedAt: new Date() })
          .where(and(eq(invoice.id, id), eq(invoice.status, 'issuing')));

        this.emitIssueFailed(orderId, updatedAt, error);
      }
    }
  }

  async issueForOrder(
    organizationSlug: string,
    orderId: string,
  ): Promise<Invoice> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    return this.issue(orderId, { sellerId: organizationId });
  }

  async issueQuietly(
    orderId: string,
    {
      isDeemedSale = false,
      previousAttemptAt = null,
    }: { isDeemedSale?: boolean; previousAttemptAt?: Date | null } = {},
  ): Promise<Invoice | undefined> {
    try {
      return await this.issue(orderId, { isDeemedSale });
    } catch (error) {
      if (error instanceof ConflictException) return;

      this.logger.error(
        `Failed to issue invoice for order ${orderId}`,
        error instanceof Error ? error.stack : String(error),
      );
      this.emitIssueFailed(orderId, previousAttemptAt, error);
    }
  }

  private async issue(
    orderId: string,
    {
      isDeemedSale = false,
      sellerId,
    }: { isDeemedSale?: boolean; sellerId?: string } = {},
  ): Promise<Invoice> {
    const row = await this.db.query.order.findFirst({
      where: and(
        eq(order.id, orderId),
        ...(sellerId ? [eq(order.sellerId, sellerId)] : []),
      ),
      with: {
        invoices: true,
        items: true,
        seller: {
          columns: {
            addressLocality: true,
            addressRegion: true,
            extendedAddress: true,
            postalCode: true,
            streetAddress: true,
            telephone: true,
          },
        },
      },
    });

    if (!row) throw notFoundError('orderNotFound');
    if (
      !row.paymentDate ||
      !(COUNTED_ORDER_STATUSES as readonly string[]).includes(row.orderStatus)
    )
      throw conflictError('notPaid');
    if (row.orderStatus === 'OrderReturned')
      throw conflictError('orderRefunded');

    const found = isDeemedSale
      ? await this.toDeemedSale(row)
      : toActiveInvoice(withInvoiceContact(row));

    const { invoice: data } = found;
    if (!data) throw invoiceNotFoundError('invoiceNotFound');
    if (data.status !== 'pending')
      throw conflictError('notPending', {
        status: invoiceStatusText(data.status),
      });

    // 綠界以 RelateNumber 唯一性防重複開立，所以要在呼叫前落地、重試時沿用同一組
    const relateNumber = data.relateNumber ?? randomUUID().replace(/-/g, '');
    const merchant = await this.ecpayInvoiceMerchantService.forStore(
      found.sellerId,
    );

    const [claimed] = await this.db
      .update(invoice)
      .set({
        merchantId: merchant?.storeMerchantId ?? null,
        relateNumber,
        status: 'issuing',
        ...(isDeemedSale && { deemedSaleAmount: found.total }),
      })
      .where(and(eq(invoice.id, data.id), eq(invoice.status, 'pending')))
      .returning();

    if (!claimed) throw conflictError('alreadyIssuing');

    const result = await this.issueOrRelease(
      claimed,
      found,
      relateNumber,
      merchant,
    );

    const [updated] = await this.db
      .update(invoice)
      .set({
        invoiceDate: fromEcpayDateTime(result.InvoiceDate),
        invoiceNumber: result.InvoiceNo,
        paymentStatus: 'PaymentComplete',
        randomNumber: result.RandomNumber,
        status: 'issued',
      })
      .where(eq(invoice.id, data.id))
      .returning();

    this.emitOrderUpdated(found.sellerId, orderId);

    if (isPrintable(updated)) await this.enqueueOriginalQuietly(updated.id);

    return updated;
  }

  // 員工免費餐點與合作對象的招待視為銷售：以門市自己為買受人，照時價開立
  // https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=G0340080&flno=3
  private async toDeemedSale<
    TOrder extends {
      customer: OrderCustomerSnapshot;
      id: string;
      invoices: Invoice[];
      items: OrderItem[];
      seller: { telephone: string | null };
    },
  >({ invoices, ...found }: TOrder) {
    const { amount, lines } = deemedSaleOf(
      found.items,
      await this.db
        .select({ items: refund.items })
        .from(refund)
        .where(and(eq(refund.orderId, found.id), isConfirmedRefund)),
    );
    if (amount <= 0) throw conflictError('orderRefunded');

    return {
      ...found,
      customer: found.seller.telephone
        ? { name: found.customer.name, telephone: found.seller.telephone }
        : found.customer,
      invoice: activeDeemedSaleInvoiceOf(invoices),
      items: lines,
      total: amount.toFixed(2),
    };
  }

  private async enqueueOriginalQuietly(invoiceId: string) {
    try {
      await this.invoicePrinterService.enqueueIssued(invoiceId);
    } catch (error) {
      this.logger.error(
        `發票 ${invoiceId} 已開立但排入列印佇列失敗，需由後台手動列印`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async issueOrRelease(
    claimed: Invoice,
    found: Omit<Parameters<typeof this.buildPayload>[0], 'invoice'>,
    relateNumber: string,
    merchant: InvoiceMerchant | null,
  ) {
    try {
      if (!merchant) throw badRequestError('invoiceMerchantMissing');

      const result = await this.ecpayIssueInvoiceService.issueInvoice(
        merchant.credentials,
        {
          ...this.buildPayload({ ...found, invoice: claimed }),
          RelateNumber: relateNumber,
        },
      );

      // 先前那次其實已經開立，維持開立中讓查證補上發票號碼
      if (result.RtnCode === RELATE_NUMBER_USED_CODE)
        throw new Error(`${result.RtnCode} ${result.RtnMsg}`);
      if (result.RtnCode !== 1)
        throw new BadGatewayException(`${result.RtnCode} ${result.RtnMsg}`);

      return result;
    } catch (error) {
      if (isRejected(error) || isMerchantMissing(error))
        await this.db
          .update(invoice)
          .set({ status: 'pending' })
          .where(eq(invoice.id, claimed.id));
      else
        this.logger.error(
          `發票 ${claimed.id} 送出後未取得綠界回覆，保留開立中等待查證`,
          error instanceof Error ? error.stack : String(error),
        );

      throw error;
    }
  }

  async getPrintForOrder(
    organizationSlug: string,
    orderId: string,
  ): Promise<OrderInvoicePrintDto> {
    const { data, organizationId } = await this.findPrintableInvoice(
      organizationSlug,
      orderId,
    );

    const copy = data.printedAt ? 'reprint' : 'original';

    // 沒有印表機或印表機離線時改用瀏覽器印，不必為了故障先移除印表機
    if (!(await this.invoicePrinterService.printerOnline(organizationId)))
      return this.getPrint(data, organizationId, copy);

    // 印表機在線就只能走印表機，否則瀏覽器那條路又會出現按取消也算已印的正本
    const job = await this.invoicePrinterService.enqueue(
      data.id,
      organizationId,
      copy,
    );
    if (!job) throw conflictError('printing');

    return { printJob: toPrintJobDto(job) };
  }

  async resolvePrintJobForOrder(
    organizationSlug: string,
    orderId: string,
    jobId: string,
    printed: boolean,
  ): Promise<PrintJobDto> {
    const { data, organizationId } = await this.findPrintableInvoice(
      organizationSlug,
      orderId,
    );

    const resolved = await this.invoicePrinterService.resolveUnknown(
      jobId,
      data.id,
      printed,
    );
    if (!resolved) throw conflictError('printJobResolved');

    this.emitOrderUpdated(organizationId, orderId);

    this.logger.warn(
      `訂單 ${orderId} 的發票 ${data.invoiceNumber} 列印結果不明，店員確認為${printed ? '已印出' : '未印出'}`,
    );

    return toPrintJobDto(resolved.reprint ?? resolved.job);
  }

  async cancelPrintJobForOrder(
    organizationSlug: string,
    orderId: string,
    jobId: string,
  ): Promise<void> {
    const { data, organizationId } = await this.findPrintableInvoice(
      organizationSlug,
      orderId,
    );

    const job = await this.invoicePrinterService.cancelQueued(jobId, data.id);
    if (!job) throw conflictError('printJobNotQueued');

    this.emitOrderUpdated(organizationId, orderId);
  }

  async confirmPrintForOrder(
    organizationSlug: string,
    orderId: string,
    jobId: string,
  ): Promise<void> {
    const { data, organizationId } = await this.findPrintableInvoice(
      organizationSlug,
      orderId,
    );

    const job = await this.invoicePrinterService.confirmBrowserPrint(
      jobId,
      data.id,
    );

    if (job) this.emitOrderUpdated(organizationId, orderId);
  }

  async resetPrintForOrder(
    organizationSlug: string,
    orderId: string,
    reason: string,
  ): Promise<Invoice> {
    const { data, organizationId } = await this.findPrintableInvoice(
      organizationSlug,
      orderId,
    );

    const [updated] = await this.db
      .update(invoice)
      .set({
        printedAt: null,
        printResetCount: sql`${invoice.printResetCount} + 1`,
        printResetReason: reason,
      })
      .where(and(eq(invoice.id, data.id), eq(invoice.status, 'issued')))
      .returning();

    if (!updated) throw conflictError('notPrintable');

    this.emitOrderUpdated(organizationId, orderId);

    this.logger.warn(
      `訂單 ${orderId} 的發票 ${data.invoiceNumber} 第 ${updated.printResetCount} 次重設列印：${reason}`,
    );

    if (await this.invoicePrinterService.hasPrinter(organizationId))
      await this.invoicePrinterService.enqueue(
        data.id,
        organizationId,
        'original',
      );

    return updated;
  }

  async voidForOrder(
    organizationSlug: string,
    orderId: string,
    { customerIdentifier, customerName, reason }: VoidInvoiceDto,
    operatorId?: string,
  ): Promise<Invoice> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, organizationId)),
      with: { invoices: { with: { allowances: true } } },
    });

    const data = found && toActiveInvoice(found).invoice;
    if (!data) throw invoiceNotFoundError('invoiceNotFound');
    if (data.status !== 'issued' || !data.invoiceNumber || !data.invoiceDate)
      throw conflictError('notVoidable', {
        status: invoiceStatusText(data.status),
      });
    if (data.allowances.length) throw conflictError('allowanceIssued');
    if (data.invoiceDate < earliestVoidableInvoiceDate(new Date()))
      throw conflictError('pastVoidablePeriod');
    if (customerName && !customerIdentifier && data.type !== 'company')
      throw badRequestError('customerNameRequiresIdentifier');

    try {
      await this.ecpayInvalidInvoiceService.invalidInvoice(
        await this.ecpayInvoiceMerchantService.get(data.merchantId),
        {
          InvoiceDate: toInvoiceDateText(data.invoiceDate),
          InvoiceNo: data.invoiceNumber,
          Reason: reason,
        },
      );
    } catch (error) {
      // 綠界可能已作廢，只是沒收到回覆；不查證的話再按一次會被拒絕，更正後的發票就開不出來
      if (!(await this.isInvalidated(data))) throw error;

      this.logger.warn(
        `發票 ${data.invoiceNumber} 作廢時綠界沒有回覆成功，經查證已作廢`,
      );
    }

    const reissues =
      found.orderStatus !== 'OrderCancelled' &&
      found.orderStatus !== 'OrderReturned';

    let current: Invoice;

    try {
      current = await this.db.transaction(async (tx) => {
        const [voided] = await tx
          .update(invoice)
          .set({
            status: 'voided',
            voidedAt: new Date(),
            voidedBy: operatorId,
            voidReason: reason,
          })
          .where(eq(invoice.id, data.id))
          .returning();
        if (!reissues) {
          await tx
            .update(refund)
            .set({
              invoiceAction: 'voided',
              invoiceError: null,
              invoiceRetryAt: null,
            })
            .where(
              and(
                eq(refund.orderId, orderId),
                eq(refund.invoiceAction, 'failed'),
              ),
            );

          return voided;
        }

        // 發票作廢得了代表綠界上已沒有折讓；新發票照訂單全額開立，退掉的部分要由退款補正排程重新開折讓
        await tx
          .update(refund)
          .set({
            allowanceNo: null,
            invoiceAction: 'failed',
            invoiceAttempts: 0,
            invoiceRetryAt: new Date(),
          })
          .where(
            and(
              eq(refund.orderId, orderId),
              inArray(refund.invoiceAction, ['allowance', 'failed']),
            ),
          );

        const [created] = await tx
          .insert(invoice)
          .values({
            id: randomUUID(),
            orderId,
            email: data.email,
            ...toInvoiceBuyer({
              ...data,
              // 開統編就是公司戶，載具與捐贈碼不能並存
              type: customerIdentifier ? 'company' : data.type,
              customerIdentifier: customerIdentifier ?? data.customerIdentifier,
              customerName: customerName ?? data.customerName,
            }),
          })
          .returning();

        return created;
      });
    } catch (error) {
      this.logger.error(
        `發票 ${data.invoiceNumber} 已於綠界作廢但本機未寫入，請以查證功能確認後人工補正`,
        error instanceof Error ? error.stack : String(error),
      );

      throw internalServerError('voidWriteFailed', {
        invoiceNumber: data.invoiceNumber,
      });
    }

    this.emitOrderUpdated(organizationId, orderId);

    return (reissues && (await this.issueQuietly(orderId))) || current;
  }

  async isInvalidated(data: Invoice): Promise<boolean> {
    const query = toGetIssueQuery(data);
    if (!query) return false;

    try {
      const result = await this.ecpayGetIssueInvoiceService.getIssue(
        await this.ecpayInvoiceMerchantService.get(data.merchantId),
        query,
      );

      return result.IIS_Invalid_Status === '1';
    } catch (error) {
      this.logger.warn(
        `發票 ${data.invoiceNumber} 作廢失敗後也查不到綠界現況：${error instanceof Error ? error.message : String(error)}`,
      );

      return false;
    }
  }

  async verifyForOrder(
    organizationSlug: string,
    orderId: string,
  ): Promise<OrderInvoiceVerificationDto> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, organizationId)),
      with: {
        invoices: {
          orderBy: (invoices, { desc }) => desc(invoices.createdAt),
        },
      },
    });

    const data = found?.invoices.find(
      ({ deemedSaleAmount, invoiceNumber }) =>
        invoiceNumber && deemedSaleAmount === null,
    );
    if (!found || !data) throw invoiceNotFoundError('invoiceNotFound');
    if (!data.invoiceNumber || !data.invoiceDate)
      throw conflictError('notIssued');

    const query = toGetIssueQuery(data);
    if (!query) throw conflictError('notIssued');

    const result = await this.ecpayGetIssueInvoiceService.getIssue(
      await this.ecpayInvoiceMerchantService.get(data.merchantId),
      query,
    );

    const invalidated = result.IIS_Invalid_Status === '1';

    return {
      invalidated,
      invoiceDate: fromEcpayDateTime(result.IIS_Create_Date),
      invoiceNumber: result.IIS_Number,
      matchesLocal:
        invalidated === (data.status === 'voided') &&
        result.IIS_Number === data.invoiceNumber &&
        Number(result.IIS_Sales_Amount) === Math.round(Number(found.total)),
      salesAmount: String(result.IIS_Sales_Amount),
      uploaded: result.IIS_Upload_Status === '1',
    };
  }

  async findVoidedForOrder(
    organizationSlug: string,
    orderId: string,
  ): Promise<VoidedInvoiceDto[]> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, organizationId)),
      columns: { id: true },
    });
    if (!found) throw notFoundError('orderNotFound');

    return this.db
      .select({
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        invoiceDate: invoice.invoiceDate,
        voidedAt: invoice.voidedAt,
        reason: invoice.voidReason,
        operatorName: user.name,
        operatorEmail: user.email,
        operatorDeleted: sql<boolean>`${invoice.voidedBy} IS NOT NULL AND ${user.id} IS NULL`,
      })
      .from(invoice)
      .leftJoin(user, eq(user.id, invoice.voidedBy))
      .where(
        and(
          eq(invoice.orderId, orderId),
          eq(invoice.status, 'voided'),
          isNull(invoice.deemedSaleAmount),
        ),
      )
      .orderBy(
        sql`${invoice.voidedAt} desc nulls last`,
        desc(invoice.createdAt),
      );
  }

  private async findPrintableInvoice(
    organizationSlug: string,
    orderId: string,
  ): Promise<{ data: PrintableInvoice; organizationId: string }> {
    const organizationId = await getOrganizationIdBySlug(
      this.db,
      organizationSlug,
    );

    const found = await this.db.query.order.findFirst({
      where: and(eq(order.id, orderId), eq(order.sellerId, organizationId)),
      with: { invoices: true },
    });

    const data = found && toActiveInvoice(found).invoice;
    if (!data) throw invoiceNotFoundError('invoiceNotFound');
    if (!isPrintable(data)) throw conflictError('notPrintable');

    return { data, organizationId };
  }

  private async getPrint(
    data: PrintableInvoice,
    organizationId: string,
    copy: PrintCopy,
  ): Promise<OrderInvoicePrintDto> {
    const job = await this.invoicePrinterService.startBrowserPrint(
      data.id,
      organizationId,
      copy,
    );
    if (!job) throw conflictError('printing');

    try {
      const printUrl = await this.ecpayInvoicePrintService.getPrintUrl(
        await this.ecpayInvoiceMerchantService.get(data.merchantId),
        data.invoiceNumber,
        data.invoiceDate,
        copy === 'reprint',
      );

      return {
        printHtml: await this.ecpayInvoicePrintService.getPrintHtml(printUrl),
        printJob: toPrintJobDto(job),
      };
    } catch (error) {
      await this.invoicePrinterService.cancelJob(
        job.id,
        organizationId,
        data.id,
      );

      throw error;
    }
  }

  private buildPayload(found: {
    customer: {
      email?: string | null;
      name: string;
      telephone?: string | null;
    };
    invoice: Invoice;
    items: { menuItemName: string; orderQuantity: number; unitPrice: string }[];
    seller: SellerAddress;
    total: string;
  }): IssuePayload {
    const { customer, invoice: data, seller } = found;
    // 整份用預購券抵掉的品項在買券時已開過發票
    const items = found.items.filter(({ unitPrice }) => Number(unitPrice) > 0);

    const itemCents = items.map((item) =>
      lineAmountCents(item.unitPrice, item.orderQuantity),
    );
    const itemAmounts = itemCents.map((cents) => cents / 100);
    const itemTotal = Math.round(
      itemCents.reduce((sum, cents) => sum + cents, 0) / 100,
    );
    const salesAmount = Math.round(Number(found.total));
    const discount = itemTotal - salesAmount;

    if (discount < 0)
      throw new Error(
        `Item total (${itemTotal}) is below SalesAmount (${salesAmount})`,
      );

    return {
      CustomerEmail: data.email || customer.email || undefined,
      CustomerPhone: toLocalPhoneNumber(customer.telephone),
      Items: [
        ...items.map((item, index) => ({
          ItemAmount: itemAmounts[index],
          ItemCount: item.orderQuantity,
          ItemName: item.menuItemName,
          ItemPrice: Number(item.unitPrice),
          ItemSeq: index + 1,
          ItemWord: ITEM_WORD,
        })),
        ...(discount > 0
          ? [
              {
                ItemAmount: -discount,
                ItemCount: 1,
                ItemName: '折扣',
                ItemPrice: -discount,
                ItemSeq: items.length + 1,
                ItemWord: ITEM_WORD,
              },
            ]
          : []),
      ],
      InvType: IssueInvoiceEcpayInvType.CommonTax,
      SalesAmount: salesAmount,
      TaxType: IssueInvoiceEcpayTaxType.Taxable,
      vat: IssueInvoiceEcpayVatType.TaxIncluded,
      ...this.buildRecipient(data, customer.name, seller),
    };
  }

  private buildRecipient(
    data: Invoice,
    customerName: string,
    seller: SellerAddress,
  ): Pick<
    IssuePayload,
    | 'CarrierNum'
    | 'CarrierType'
    | 'CustomerAddr'
    | 'CustomerIdentifier'
    | 'CustomerName'
    | 'Donation'
    | 'LoveCode'
    | 'Print'
  > {
    switch (data.type) {
      case 'company':
        return {
          CarrierType: IssueInvoiceEcpayCarrierType.None,
          // 作廢時補打統編的發票沒有買受人地址，與個人紙本發票一樣帶門市地址過檢核
          CustomerAddr: data.customerAddr ?? toAddressText(seller),
          CustomerIdentifier: data.customerIdentifier ?? undefined,
          CustomerName: data.customerName || customerName,
          Donation: IssueInvoiceEcpayDonation.No,
          Print: IssueInvoiceEcpayPrint.Yes,
        };
      case 'donate':
        return {
          CarrierType: IssueInvoiceEcpayCarrierType.None,
          CustomerName: customerName,
          Donation: IssueInvoiceEcpayDonation.Yes,
          LoveCode: data.donateCode ?? undefined,
          Print: IssueInvoiceEcpayPrint.No,
        };
      case 'personal':
        // 不索取載具就是要紙本；Print=1 才拿得到列印網址，而綠界要求一併帶買受人地址。
        // 證明聯不印買受人地址，現場也沒有地址可問，帶開立店家的地址過檢核即可
        if (!data.carrierType)
          return {
            CarrierType: IssueInvoiceEcpayCarrierType.None,
            CustomerAddr: toAddressText(seller),
            CustomerName: customerName,
            Donation: IssueInvoiceEcpayDonation.No,
            Print: IssueInvoiceEcpayPrint.Yes,
          };

        return {
          CarrierNum:
            data.carrierType === 'individual'
              ? ''
              : (data.carrierNum ?? undefined),
          CarrierType: CARRIER_TYPE[data.carrierType],
          CustomerName: customerName,
          Donation: IssueInvoiceEcpayDonation.No,
          Print: IssueInvoiceEcpayPrint.No,
        };
    }
  }
}
