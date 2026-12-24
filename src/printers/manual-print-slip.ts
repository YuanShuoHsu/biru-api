import { line, wrapText } from './receipt-text.js';

export const buildManualPrintSlip = (text: string, copies: number): string => {
  const slip = [
    ...text
      .replace(/\r\n?/g, '\n')
      .replace(/\t/g, ' ')
      .split('\n')
      .flatMap(wrapText)
      .map(line),
    '<cut type="feed"/>',
  ].join('');

  return [
    '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">',
    // https://download4.epson.biz/sec_pubs/pos/reference_en/epos_print/ref_epos_print_xml_en_xmlforcontrollingprinter_text.html
    '<text lang="mul" smooth="true"/>',
    slip.repeat(copies),
    '</epos-print>',
  ].join('');
};
