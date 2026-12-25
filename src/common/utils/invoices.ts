import type {
  Invoice,
  InvoicePrintJob,
  InvoiceType,
} from '../../db/schema/invoices.js';

type InvoiceBuyer = Pick<
  Invoice,
  | 'carrierNum'
  | 'carrierType'
  | 'customerAddr'
  | 'customerIdentifier'
  | 'customerName'
  | 'donateCode'
  | 'type'
>;

export const toInvoiceBuyer = ({
  type,
  ...fields
}: Partial<Omit<InvoiceBuyer, 'type'>> & {
  type: InvoiceType;
}): InvoiceBuyer => {
  const none: InvoiceBuyer = {
    carrierNum: null,
    carrierType: null,
    customerAddr: null,
    customerIdentifier: null,
    customerName: null,
    donateCode: null,
    type,
  };

  switch (type) {
    case 'company':
      return {
        ...none,
        customerAddr: fields.customerAddr ?? null,
        customerIdentifier: fields.customerIdentifier ?? null,
        customerName: fields.customerName ?? null,
      };
    case 'donate':
      return { ...none, donateCode: fields.donateCode ?? null };
    case 'personal':
      return {
        ...none,
        carrierNum: (fields.carrierType && fields.carrierNum) || null,
        carrierType: fields.carrierType ?? null,
      };
  }
};

export const toActiveInvoice = <
  TOrder extends {
    invoices: Pick<Invoice, 'deemedSaleAmount' | 'status'>[];
  },
>({
  invoices,
  ...rest
}: TOrder): Omit<TOrder, 'invoices'> & {
  invoice: TOrder['invoices'][number] | null;
} => ({
  ...rest,
  invoice:
    invoices.find(
      ({ deemedSaleAmount, status }) =>
        status !== 'voided' && deemedSaleAmount === null,
    ) ?? null,
});

export const activeDeemedSaleInvoiceOf = <
  TInvoice extends Pick<Invoice, 'deemedSaleAmount' | 'status'>,
>(
  invoices: TInvoice[],
): TInvoice | null =>
  invoices.find(
    ({ deemedSaleAmount, status }) =>
      status !== 'voided' && deemedSaleAmount !== null,
  ) ?? null;

// 平板訂單以 email 認列會員，打錯 email 時買受人是別人，會員自己看的訂單不帶
export const withoutInvoiceBuyer = <TInvoice extends object>(
  data: TInvoice,
) => ({
  ...data,
  carrierNum: null,
  customerAddr: null,
  customerIdentifier: null,
  customerName: null,
  donateCode: null,
  email: null,
});

export type PrintableInvoice = Invoice & {
  invoiceDate: Date;
  invoiceNumber: string;
};

export const isPrintable = (data: Invoice): data is PrintableInvoice =>
  data.status === 'issued' &&
  data.deemedSaleAmount === null &&
  !!data.invoiceNumber &&
  !!data.invoiceDate &&
  !data.carrierType &&
  data.type !== 'donate';

export const toPrintJobDto = ({
  copy,
  createdAt,
  errorCode,
  id,
  sentAt,
  status,
}: InvoicePrintJob) => ({ copy, createdAt, errorCode, id, sentAt, status });

export const IN_FLIGHT_PRINT_JOB_STATUSES = [
  'queued',
  'sent',
  'unknown',
] as const satisfies InvoicePrintJob['status'][];

export const INVOICE_VOIDED_AT_ECPAY = 'INVOICE_VOIDED_AT_ECPAY';

export const withPrintJob = <
  TInvoice extends { printJobs: InvoicePrintJob[] },
>({
  printJobs: [printJob],
  ...rest
}: TInvoice) => ({
  ...rest,
  printJob: printJob ? toPrintJobDto(printJob) : null,
});
