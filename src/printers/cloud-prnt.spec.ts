import {
  isDownloadFailedCode,
  isPrintedCode,
  parseCloudPrntPoll,
  printerProblemOf,
} from './cloud-prnt.js';

describe('CloudPRNT', () => {
  it('讀得懂官方範例的輪詢內容', () => {
    expect(
      parseCloudPrntPoll({
        clientAction: null,
        jobToken: 'PrintJob1',
        printerMAC: '00:11:e5:06:04:ff',
        printingInProgress: true,
        status: '23 6 0 0 0 0 0 0 0 ',
        statusCode: '200%20OK',
      }),
    ).toEqual({ printingInProgress: true, statusCode: '200' });
  });

  it.each([
    undefined,
    null,
    'x',
    {},
    { statusCode: 'OK' },
    { statusCode: 200 },
  ])('缺少狀態碼的輪詢 %j 視為無效', (body) => {
    expect(parseCloudPrntPoll(body)).toBeNull();
  });

  it.each([
    ['OK', true],
    ['200 OK', true],
    ['200%20OK', true],
    ['', false],
    ['511 Decoding error', false],
  ])('結果 %j 是否印好：%s', (code, printed) => {
    expect(isPrintedCode(code)).toBe(printed);
  });

  it('下載失敗的確定沒印', () => {
    expect(isDownloadFailedCode('520 Download timeout')).toBe(true);
    expect(isDownloadFailedCode('511')).toBe(false);
  });

  it.each([
    [null, null],
    ['200', null],
    ['201', null],
    ['211', 'paperLow'],
    ['410', 'paperOut'],
    ['420', 'coverOpen'],
    ['499', 'other'],
  ])('狀態碼 %s 對應 %s', (statusCode, problem) => {
    expect(printerProblemOf(statusCode)).toBe(problem);
  });
});
