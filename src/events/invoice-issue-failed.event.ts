export const INVOICE_ISSUE_FAILED_EVENT = 'invoice.issueFailed';

export interface InvoiceIssueFailedEvent {
  merchantMissing: boolean;
  orderId: string;
  previousAttemptAt: Date | null;
  rejection: string | null;
}
