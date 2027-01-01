import { Inject, Injectable } from '@nestjs/common';

import { randomUUID } from 'crypto';
import {
  and,
  asc,
  count,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
  type Column,
  type SQL,
} from 'drizzle-orm';

import { platformDateString } from '../common/constants/timezone.js';
import {
  buildFilterCondition,
  buildQuickFilterCondition,
  escapeLike,
  localTimeText,
} from '../common/utils/data-grid-filters.js';
import {
  type NullsAs,
  orderByDirection,
} from '../common/utils/data-grid-sort.js';
import { roundMoney } from '../common/utils/money.js';
import { isUniqueViolation } from '../common/utils/pg-errors.js';
import { organizationInvoiceSetting } from '../db/schema/ecpay-merchants.js';
import {
  inventoryReceipt,
  supplier,
  supplierBill,
  type Supplier,
} from '../db/schema/inventory.js';
import { organization } from '../db/schema/organizations.js';
import { user } from '../db/schema/users.js';
import { deleteRetainingReferences } from '../deleted-records/set-null-references.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  type CreateSupplierBillDto,
  type PaySupplierBillDto,
  SUPPLIER_BILL_BOOLEAN_FILTER_FIELDS,
  SUPPLIER_BILL_DATE_FILTER_FIELDS,
  SUPPLIER_BILL_ENUM_FILTER_FIELDS,
  SUPPLIER_BILL_NUMBER_FILTER_FIELDS,
  SUPPLIER_BILL_PLAIN_DATE_FILTER_FIELDS,
  SUPPLIER_BILL_STRING_FILTER_FIELDS,
  type SupplierBillListResponseDto,
  type SupplierBillQueryDto,
  type SupplierBillResponseDto,
  type SupplierBillStatus,
  type SupplierBillSuggestionDto,
  type SupplierBillSuggestionQueryDto,
  type SupplierPayablesResponseDto,
  type UpdateSupplierBillDto,
} from './dto/supplier-bill.dto.js';
import {
  badRequestError,
  conflictError,
  notFoundError,
} from './inventory-errors.js';
import { receiptTotalCost } from './inventory-transactions.service.js';
import {
  dueOnOf,
  invoicePeriodOf,
  isFilingPeriodAllowed,
  suppliedOnOf,
} from './supplier-billing.js';

type Tx = Pick<DrizzleDB, 'delete' | 'insert' | 'select' | 'update'>;

type PaymentTermsRow = Pick<Supplier, 'paymentTerms' | 'paymentTermDays'>;

const AMOUNT_TOLERANCE = 1;

const inBill = eq(inventoryReceipt.supplierBillId, supplierBill.id);

const receiptCount =
  sql<number>`(select count(*) from ${inventoryReceipt} where ${inBill})`.mapWith(
    Number,
  );

const receiptsTotalCost = sql<
  string | null
>`(select case when count(*) = count(${receiptTotalCost}) then sum(${receiptTotalCost}) end
  from ${inventoryReceipt} where ${inBill})`;

const invoiceMissing = sql<boolean>`(${supplier.uniformInvoice} and ${supplierBill.invoiceNumber} is null)`;

const amountDiffers = sql<boolean>`coalesce(abs(${supplierBill.totalAmount} - ${receiptsTotalCost}) > ${sql.raw(String(AMOUNT_TOLERANCE))}, false)`;

const isOverdue = (now: Date) =>
  sql`${supplierBill.dueOn} < ${platformDateString(now)}::date`;

const statusSql = (now: Date) => sql<SupplierBillStatus>`(case
  when ${supplierBill.paidOn} is not null then 'paid'
  when ${isOverdue(now)} then 'overdue'
  else 'unpaid' end)`;

const billColumns = (now: Date) => ({
  id: supplierBill.id,
  organizationId: supplierBill.organizationId,
  supplierId: supplierBill.supplierId,
  supplierName: supplier.name,
  invoiceNumber: supplierBill.invoiceNumber,
  invoiceDate: supplierBill.invoiceDate,
  filingPeriod: supplierBill.filingPeriod,
  inputTaxDeductible: supplierBill.inputTaxDeductible,
  invoiceMissing,
  untaxedAmount: supplierBill.untaxedAmount,
  taxAmount: supplierBill.taxAmount,
  totalAmount: supplierBill.totalAmount,
  priceCurrency: organization.currency,
  dueOn: supplierBill.dueOn,
  paidOn: supplierBill.paidOn,
  paymentMethod: supplierBill.paymentMethod,
  status: statusSql(now),
  receiptCount,
  receiptsTotalCost,
  amountDiffers,
  note: supplierBill.note,
  createdBy: supplierBill.createdBy,
  createdByName: user.name,
  createdByEmail: user.email,
  createdAt: supplierBill.createdAt,
  updatedAt: supplierBill.updatedAt,
});

const SUPPLIER_BILL_SORT_NULLS: Partial<Record<string, NullsAs>> = {
  filingPeriod: 'last',
  invoiceDate: 'last',
  invoiceNumber: 'last',
  note: 'last',
  paidOn: 'last',
  paymentMethod: 'last',
};

const ownBill = (organizationId: string, id: string) =>
  and(eq(supplierBill.id, id), eq(supplierBill.organizationId, organizationId));

const invoiceValuesOf = ({
  filingPeriod,
  inputTaxDeductible = false,
  invoiceDate,
  invoiceNumber,
}: UpdateSupplierBillDto) => {
  if (!invoiceNumber !== !invoiceDate)
    throw badRequestError('supplierBillInvoiceIncomplete');
  if (!invoiceNumber || !invoiceDate) {
    if (inputTaxDeductible)
      throw badRequestError('supplierBillInvoiceRequired');

    return {
      filingPeriod: null,
      inputTaxDeductible,
      invoiceDate: null,
      invoiceNumber: null,
    };
  }
  if (filingPeriod && !isFilingPeriodAllowed(filingPeriod, invoiceDate))
    throw badRequestError('supplierBillFilingPeriodInvalid');

  return {
    filingPeriod: filingPeriod ?? invoicePeriodOf(invoiceDate),
    inputTaxDeductible,
    invoiceDate,
    invoiceNumber,
  };
};

const amountsOf = ({ taxAmount, totalAmount }: UpdateSupplierBillDto) => {
  const untaxedAmount = roundMoney(Number(totalAmount) - Number(taxAmount));
  if (untaxedAmount < 0) throw badRequestError('supplierBillTaxExceedsTotal');

  return { taxAmount, totalAmount, untaxedAmount: String(untaxedAmount) };
};

const throwDuplicated = (error: unknown): never => {
  throw isUniqueViolation(error)
    ? conflictError('supplierBillInvoiceDuplicated')
    : error;
};

@Injectable()
export class SupplierBillsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    query: SupplierBillQueryDto = {},
    now = new Date(),
  ): Promise<SupplierBillListResponseDto> {
    const {
      limit = 10,
      offset = 0,
      filterField,
      filterOperator,
      filterValue,
      quickFilterEnums,
      quickFilterValue,
      sortBy,
      sortDirection = 'asc',
    } = query;

    const fieldMap: Record<string, Column | SQL> = {
      supplierName: supplier.name,
      invoiceNumber: supplierBill.invoiceNumber,
      filingPeriod: supplierBill.filingPeriod,
      note: supplierBill.note,
      untaxedAmount: supplierBill.untaxedAmount,
      taxAmount: supplierBill.taxAmount,
      totalAmount: supplierBill.totalAmount,
      invoiceDate: supplierBill.invoiceDate,
      dueOn: supplierBill.dueOn,
      paidOn: supplierBill.paidOn,
      createdAt: supplierBill.createdAt,
      status: statusSql(now),
      paymentMethod: supplierBill.paymentMethod,
      invoiceMissing,
      inputTaxDeductible: supplierBill.inputTaxDeductible,
    };

    const tiebreakers = [asc(supplierBill.dueOn), asc(supplierBill.id)];
    const orderBy = sortBy
      ? [
          orderByDirection(
            fieldMap[sortBy],
            sortDirection,
            SUPPLIER_BILL_SORT_NULLS[sortBy],
          ),
          ...tiebreakers,
        ]
      : [asc(isNotNull(supplierBill.paidOn)), ...tiebreakers];

    const where = and(
      eq(supplierBill.organizationId, organizationId),
      filterField && filterOperator
        ? buildFilterCondition(
            filterField,
            filterOperator,
            filterValue,
            fieldMap,
            SUPPLIER_BILL_STRING_FILTER_FIELDS,
            SUPPLIER_BILL_DATE_FILTER_FIELDS,
            SUPPLIER_BILL_ENUM_FILTER_FIELDS,
            SUPPLIER_BILL_NUMBER_FILTER_FIELDS,
            SUPPLIER_BILL_PLAIN_DATE_FILTER_FIELDS,
            [],
            SUPPLIER_BILL_BOOLEAN_FILTER_FIELDS,
          )
        : undefined,
      buildQuickFilterCondition({
        enumFields: SUPPLIER_BILL_ENUM_FILTER_FIELDS,
        fieldMap,
        quickFilterEnums,
        quickFilterValue,
        textConditions: (value) =>
          [
            supplier.name,
            supplierBill.invoiceNumber,
            supplierBill.filingPeriod,
            supplierBill.note,
            sql`to_char(${supplierBill.invoiceDate}, 'YYYY/MM/DD')`,
            sql`to_char(${supplierBill.dueOn}, 'YYYY/MM/DD')`,
            sql`to_char(${supplierBill.paidOn}, 'YYYY/MM/DD')`,
            localTimeText(supplierBill.createdAt),
          ].map((column) => ilike(column, `%${escapeLike(value)}%`)),
      }),
    );

    const [data, [{ total }]] = await Promise.all([
      this.selectBills(where, now)
        .orderBy(...orderBy)
        .limit(limit)
        .offset(offset),
      this.db
        .select({ total: count() })
        .from(supplierBill)
        .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
        .where(where),
    ]);

    return { data, total };
  }

  async findOne(
    organizationId: string,
    id: string,
    now = new Date(),
  ): Promise<SupplierBillResponseDto> {
    const [[bill], receipts] = await Promise.all([
      this.selectBills(ownBill(organizationId, id), now),
      this.db
        .select({
          id: inventoryReceipt.id,
          receivedAt: inventoryReceipt.receivedAt,
          totalCost: receiptTotalCost,
          note: inventoryReceipt.note,
        })
        .from(inventoryReceipt)
        .where(
          and(
            eq(inventoryReceipt.supplierBillId, id),
            eq(inventoryReceipt.organizationId, organizationId),
          ),
        )
        .orderBy(asc(inventoryReceipt.receivedAt), asc(inventoryReceipt.id)),
    ]);
    if (!bill) throw notFoundError('supplierBillNotFound');

    return { ...bill, receipts };
  }

  async findPayables(
    organizationId: string,
    now = new Date(),
  ): Promise<SupplierPayablesResponseDto> {
    const [[store], bills, receipts] = await Promise.all([
      this.db
        .select({ priceCurrency: organization.currency })
        .from(organization)
        .where(eq(organization.id, organizationId)),
      this.db
        .select({
          supplierId: supplierBill.supplierId,
          supplierName: supplier.name,
          unpaidAmount: sql`sum(${supplierBill.totalAmount})`.mapWith(Number),
          unpaidCount: count(),
          nextDueOn: sql<string>`min(${supplierBill.dueOn})::text`,
          overdueAmount:
            sql`coalesce(sum(${supplierBill.totalAmount}) filter (where ${isOverdue(now)}), 0)`.mapWith(
              Number,
            ),
          overdueCount: sql`count(*) filter (where ${isOverdue(now)})`.mapWith(
            Number,
          ),
        })
        .from(supplierBill)
        .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
        .where(
          and(
            eq(supplierBill.organizationId, organizationId),
            isNull(supplierBill.paidOn),
          ),
        )
        .groupBy(supplierBill.supplierId, supplier.name),
      this.db
        .select({
          supplierId: supplier.id,
          supplierName: supplier.name,
          totalCost: receiptTotalCost,
        })
        .from(inventoryReceipt)
        .innerJoin(supplier, eq(supplier.id, inventoryReceipt.supplierId))
        .where(
          and(
            eq(inventoryReceipt.organizationId, organizationId),
            isNull(inventoryReceipt.supplierBillId),
          ),
        ),
    ]);

    const payables = new Map(
      bills.map((row) => [
        row.supplierId,
        {
          ...row,
          nextDueOn: row.nextDueOn as string | null,
          unbilledReceiptCount: 0,
          unbilledCost: 0 as number | null,
        },
      ]),
    );
    for (const { supplierId, supplierName, totalCost } of receipts) {
      const payable = payables.get(supplierId) ?? {
        supplierId,
        supplierName,
        unpaidAmount: 0,
        unpaidCount: 0,
        nextDueOn: null,
        overdueAmount: 0,
        overdueCount: 0,
        unbilledReceiptCount: 0,
        unbilledCost: 0,
      };
      payables.set(supplierId, {
        ...payable,
        unbilledReceiptCount: payable.unbilledReceiptCount + 1,
        unbilledCost:
          payable.unbilledCost === null || totalCost === null
            ? null
            : roundMoney(payable.unbilledCost + Number(totalCost)),
      });
    }
    const suppliers = [...payables.values()].sort(
      (a, b) =>
        (a.nextDueOn ?? '9999').localeCompare(b.nextDueOn ?? '9999') ||
        a.supplierName.localeCompare(b.supplierName) ||
        a.supplierId.localeCompare(b.supplierId),
    );
    const sumOf = (field: 'overdueAmount' | 'unpaidAmount') =>
      roundMoney(suppliers.reduce((sum, row) => sum + row[field], 0));

    return {
      priceCurrency: store.priceCurrency,
      unpaidAmount: sumOf('unpaidAmount'),
      overdueAmount: sumOf('overdueAmount'),
      suppliers,
    };
  }

  async suggest(
    organizationId: string,
    {
      invoiceDate,
      receiptIds = [],
      supplierId,
    }: SupplierBillSuggestionQueryDto,
  ): Promise<SupplierBillSuggestionDto> {
    const [terms, receipts, setting] = await Promise.all([
      this.paymentTermsOf(this.db, organizationId, supplierId),
      receiptIds.length
        ? this.db
            .select({
              receivedAt: inventoryReceipt.receivedAt,
              totalCost: receiptTotalCost,
            })
            .from(inventoryReceipt)
            .where(
              and(
                inArray(inventoryReceipt.id, receiptIds),
                eq(inventoryReceipt.organizationId, organizationId),
                eq(inventoryReceipt.supplierId, supplierId),
              ),
            )
        : [],
      this.db.query.organizationInvoiceSetting.findFirst({
        where: eq(organizationInvoiceSetting.organizationId, organizationId),
        columns: { taxId: true },
      }),
    ]);
    const suppliedOn = suppliedOnOf(
      receipts.map(({ receivedAt }) => receivedAt),
      invoiceDate,
    );

    return {
      receiptsTotalCost:
        receipts.length && receipts.every(({ totalCost }) => totalCost !== null)
          ? receipts
              .reduce((sum, { totalCost }) => sum + Number(totalCost), 0)
              .toFixed(2)
          : null,
      dueOn: suppliedOn && dueOnOf(terms, suppliedOn),
      inputTaxDeductible: Boolean(setting?.taxId),
    };
  }

  async create(
    organizationId: string,
    { supplierId, ...dto }: CreateSupplierBillDto,
    createdBy: string,
  ): Promise<SupplierBillResponseDto> {
    const id = randomUUID();
    const values = { ...invoiceValuesOf(dto), ...amountsOf(dto) };

    await this.db
      .transaction(async (tx) => {
        const terms = await this.paymentTermsOf(tx, organizationId, supplierId);
        const receivedAts = await this.lockReceipts(
          tx,
          organizationId,
          id,
          supplierId,
          dto.receiptIds,
        );

        await tx.insert(supplierBill).values({
          ...values,
          id,
          createdBy,
          dueOn: this.resolveDueOn(dto, terms, receivedAts),
          note: dto.note,
          organizationId,
          supplierId,
        });
        await this.linkReceipts(tx, id, dto.receiptIds);
      })
      .catch(throwDuplicated);

    return this.findOne(organizationId, id);
  }

  async update(
    organizationId: string,
    id: string,
    { expectedUpdatedAt, ...dto }: UpdateSupplierBillDto,
  ): Promise<SupplierBillResponseDto> {
    const values = { ...invoiceValuesOf(dto), ...amountsOf(dto) };

    await this.db
      .transaction(async (tx) => {
        const [existing] = await tx
          .select({
            dueOn: supplierBill.dueOn,
            supplierId: supplierBill.supplierId,
            updatedAt: supplierBill.updatedAt,
          })
          .from(supplierBill)
          .where(ownBill(organizationId, id))
          .for('update');
        if (!existing) throw notFoundError('supplierBillNotFound');
        if (
          expectedUpdatedAt !== undefined &&
          existing.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)
        )
          throw conflictError('supplierBillModified');

        const terms = await this.paymentTermsOf(
          tx,
          organizationId,
          existing.supplierId,
        );
        const receivedAts = await this.lockReceipts(
          tx,
          organizationId,
          id,
          existing.supplierId,
          dto.receiptIds,
        );
        const dueOn = this.resolveDueOn(dto, terms, receivedAts);

        await tx
          .update(supplierBill)
          .set({
            ...values,
            dueOn,
            ...(dueOn !== existing.dueOn && {
              dueNotifiedAt: null,
              overdueNotifiedAt: null,
            }),
            note: dto.note ?? null,
            updatedAt: new Date(),
          })
          .where(eq(supplierBill.id, id));
        await tx
          .update(inventoryReceipt)
          .set({ supplierBillId: null })
          .where(
            and(
              eq(inventoryReceipt.supplierBillId, id),
              dto.receiptIds.length
                ? notInArray(inventoryReceipt.id, dto.receiptIds)
                : undefined,
            ),
          );
        await this.linkReceipts(tx, id, dto.receiptIds);
      })
      .catch(throwDuplicated);

    return this.findOne(organizationId, id);
  }

  async setPayment(
    organizationId: string,
    id: string,
    payment: PaySupplierBillDto | null,
  ): Promise<SupplierBillResponseDto> {
    const updated = await this.db
      .update(supplierBill)
      .set({
        paidOn: payment?.paidOn ?? null,
        paymentMethod: payment?.paymentMethod ?? null,
        updatedAt: new Date(),
      })
      .where(ownBill(organizationId, id))
      .returning({ id: supplierBill.id });
    if (!updated.length) throw notFoundError('supplierBillNotFound');

    return this.findOne(organizationId, id);
  }

  async remove(organizationId: string, id: string): Promise<void> {
    const deleted = await this.db.transaction((tx) =>
      deleteRetainingReferences(tx, 'supplier_bill', id, () =>
        tx
          .delete(supplierBill)
          .where(ownBill(organizationId, id))
          .returning({ id: supplierBill.id }),
      ),
    );
    if (!deleted.length) throw notFoundError('supplierBillNotFound');
  }

  private selectBills(where: SQL | undefined, now: Date) {
    return this.db
      .select(billColumns(now))
      .from(supplierBill)
      .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
      .innerJoin(organization, eq(organization.id, supplierBill.organizationId))
      .leftJoin(user, eq(user.id, supplierBill.createdBy))
      .where(where);
  }

  private resolveDueOn(
    { dueOn, invoiceDate }: UpdateSupplierBillDto,
    terms: PaymentTermsRow,
    receivedAts: Date[],
  ): string {
    if (dueOn) return dueOn;

    const suppliedOn = suppliedOnOf(receivedAts, invoiceDate);
    const suggested = suppliedOn && dueOnOf(terms, suppliedOn);
    if (!suggested) throw badRequestError('supplierBillDueOnMissing');

    return suggested;
  }

  private async paymentTermsOf(
    db: Pick<DrizzleDB, 'select'>,
    organizationId: string,
    supplierId: string,
  ): Promise<PaymentTermsRow> {
    const [found] = await db
      .select({
        paymentTerms: supplier.paymentTerms,
        paymentTermDays: supplier.paymentTermDays,
      })
      .from(supplier)
      .where(
        and(
          eq(supplier.id, supplierId),
          eq(supplier.organizationId, organizationId),
        ),
      );
    if (!found) throw notFoundError('supplierNotFound');

    return found;
  }

  private async lockReceipts(
    tx: Tx,
    organizationId: string,
    billId: string,
    supplierId: string,
    receiptIds: string[],
  ): Promise<Date[]> {
    if (!receiptIds.length) return [];

    const rows = await tx
      .select({ receivedAt: inventoryReceipt.receivedAt })
      .from(inventoryReceipt)
      .where(
        and(
          inArray(inventoryReceipt.id, receiptIds),
          eq(inventoryReceipt.organizationId, organizationId),
          eq(inventoryReceipt.supplierId, supplierId),
          or(
            isNull(inventoryReceipt.supplierBillId),
            eq(inventoryReceipt.supplierBillId, billId),
          ),
        ),
      )
      .orderBy(asc(inventoryReceipt.id))
      .for('no key update');
    if (rows.length !== receiptIds.length)
      throw conflictError('supplierBillReceiptUnavailable');

    return rows.map(({ receivedAt }) => receivedAt);
  }

  private async linkReceipts(tx: Tx, billId: string, receiptIds: string[]) {
    if (!receiptIds.length) return;

    await tx
      .update(inventoryReceipt)
      .set({ supplierBillId: billId })
      .where(inArray(inventoryReceipt.id, receiptIds));
  }
}
