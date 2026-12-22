import {
  columns,
  formatAmount,
  line,
  LINE_DOTS,
  RULE,
  textDots,
} from '../printers/receipt-text.js';

export interface OrderDetailReceiptInput {
  headerRows: [left: string, right: string][];
  items: {
    details: string[];
    name: string;
    quantity: number;
    unitPrice: number;
  }[];
  notInvoice: string;
  storeName: string;
  title: string;
  totals: [label: string, amount: number][];
}

export const buildOrderDetailReceipt = ({
  headerRows,
  items,
  notInvoice,
  storeName,
  title,
  totals,
}: OrderDetailReceiptInput): string =>
  [
    '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">',
    '<text lang="zh-hant" smooth="true"/>',
    '<text align="center"/>',
    `<text width="${textDots(storeName) * 2 <= LINE_DOTS ? 2 : 1}" height="2" em="true"/>`,
    line(storeName),
    '<text width="2" height="2" em="true"/>',
    line(title),
    '<text width="1" height="1" em="false"/>',
    line(notInvoice),
    '<text align="left"/>',
    ...headerRows.map(([left, right]) => columns(left, right)),
    line(RULE),
    ...items.flatMap(({ details, name, quantity, unitPrice }) => [
      line(name),
      ...details.map((detail) => line(`  ${detail}`)),
      columns(
        `  ${formatAmount(unitPrice)} x ${quantity}`,
        formatAmount(unitPrice * quantity),
      ),
    ]),
    line(RULE),
    ...totals.map(([label, amount]) => columns(label, formatAmount(amount))),
    '<cut type="feed"/>',
    '</epos-print>',
  ].join('');
