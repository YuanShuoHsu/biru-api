// https://www.rfc-editor.org/rfc/rfc4180
export const parseCsv = (input: string): string[][] | null => {
  const text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let rowStarted = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    rowStarted = true;

    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        quoted = false;
        if (!/^(?:,|\r|\n|)$/.test(text[index + 1] ?? '')) return null;
      }
    } else if (char === '"') {
      if (field) return null;
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      rows.push([...row, field]);
      row = [];
      field = '';
      rowStarted = false;
    } else field += char;
  }

  if (quoted) return null;
  if (rowStarted) rows.push([...row, field]);

  return rows;
};
