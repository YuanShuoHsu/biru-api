import { parseCsv } from './csv.js';

describe('parseCsv', () => {
  it('以逗號與 CRLF 分欄分列，結尾的換行不多出一列', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('也接受只用 LF 換行與沒有結尾換行的檔案', () => {
    expect(parseCsv('a,b\n1,')).toEqual([
      ['a', 'b'],
      ['1', ''],
    ]);
  });

  it('去掉開頭的 BOM', () => {
    expect(parseCsv('\uFEFFname\r\n宇治')).toEqual([['name'], ['宇治']]);
  });

  it('引號內的逗號、換行與跳脫的雙引號都是欄位內容', () => {
    expect(parseCsv('"a,b","第一行\r\n第二行","說""好"""\r\n""')).toEqual([
      ['a,b', '第一行\r\n第二行', '說"好"'],
      [''],
    ]);
  });

  it('保留中間的空白列，讓列號對得上試算表', () => {
    expect(parseCsv('a\r\n\r\nb')).toEqual([['a'], [''], ['b']]);
  });

  it.each([
    ['未閉合的引號', '"a,b\r\n1,2'],
    ['結束引號後還有文字', '"a"b,c'],
    ['未加引號的欄位中間有引號', 'a"b,c'],
  ])('%s時回傳 null', (_, input) => {
    expect(parseCsv(input)).toBeNull();
  });
});
