// https://star-m.jp/products/s_print/sdk/StarCloudPRNT/manual/en/protocol-reference/index.html
export const CLOUD_PRNT_PATH = 'printers/cloudprnt';

export const PRINTER_PROBLEMS = [
  'coverOpen',
  'other',
  'paperJam',
  'paperLow',
  'paperOut',
] as const;
export type PrinterProblem = (typeof PRINTER_PROBLEMS)[number];

const PROBLEMS: Record<string, PrinterProblem | undefined> = {
  '211': 'paperLow',
  '410': 'paperOut',
  '411': 'paperJam',
  '420': 'coverOpen',
};

export const isReady = (statusCode: string) => statusCode.startsWith('2');

// https://star-m.jp/products/s_print/sdk/StarCloudPRNT/manual/en/protocol-reference/common-spec-reference/printer-status-code/index.html
export const printerProblemOf = (
  statusCode: string | null,
): PrinterProblem | null =>
  statusCode === null
    ? null
    : (PROBLEMS[statusCode] ?? (isReady(statusCode) ? null : 'other'));

/** 印表機送來的是 URL 編碼的「代碼 說明」，例如 200%20OK */
export const parseStatusCode = (value: unknown): string | null =>
  typeof value === 'string'
    ? (/^\d{3,4}(?=$|\s|%20|\+)/.exec(value.trim())?.[0] ?? null)
    : null;

// 文件的說明寫成功時是 OK，範例卻是 200 OK
export const isPrintedCode = (code: string) =>
  code === 'OK' || isReady(parseStatusCode(code) ?? '');

// 印表機沒拿到圖就放棄，確定沒印
const DOWNLOAD_FAILED_CODES = new Set(['520', '521']);

export const isDownloadFailedCode = (code: string) =>
  DOWNLOAD_FAILED_CODES.has(parseStatusCode(code) ?? '');

export type CloudPrntPoll = {
  printingInProgress: boolean;
  statusCode: string;
};

export const parseCloudPrntPoll = (body: unknown): CloudPrntPoll | null => {
  if (typeof body !== 'object' || body === null) return null;

  const { printingInProgress, statusCode } = body as Record<string, unknown>;
  const code = parseStatusCode(statusCode);

  return code
    ? { printingInProgress: printingInProgress === true, statusCode: code }
    : null;
};
