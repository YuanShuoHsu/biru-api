export const INVOICE_ISSUE_FAILED_EVENT = 'invoice.issueFailed';

export interface InvoiceIssueFailedEvent {
  orderId: string;
  previousAttemptAt: Date | null;
  rejection: string | null;
}
