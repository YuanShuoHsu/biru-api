import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { create as createFont, type Font } from 'fontkit';
import PDFDocument from 'pdfkit';

import type { Language } from '../db/schema/enums.js';

export type Cmyk = [number, number, number, number];
type GlyphPiece = { char: string; font: string };
export type TextStyle = {
  width: number;
  characterSpacing?: number;
  align?: 'left' | 'center' | 'right';
};
type Run = { font: string; text: string; width: number };
export type Line = { runs: Run[]; width: number; height: number };

const BREAKS_AROUND = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const NO_BREAK_BEFORE = /^[\u00a0)\],、。，．：；！？）」』】〉》〕｝％・ー…]/u;
const NO_BREAK_AFTER = /[\u00a0([（「『【〈《〔｛]$/u;

const textOf = (pieces: GlyphPiece[]) =>
  pieces.map(({ char }) => char).join('');
const isSpace = (pieces: GlyphPiece[]) =>
  pieces.every(({ char }) => char === ' ');
const isWordChar = (char: string) => char !== ' ' && !BREAKS_AROUND.test(char);

const segmentsOf = (pieces: GlyphPiece[]) => {
  const units: GlyphPiece[][] = [];
  for (const piece of pieces) {
    const last = units.at(-1);
    const previous = last?.at(-1);
    if (last && previous && isWordChar(previous.char) && isWordChar(piece.char))
      last.push(piece);
    else units.push([piece]);
  }

  const segments: GlyphPiece[][] = [];
  for (const unit of units) {
    const last = segments.at(-1);
    if (
      last &&
      (NO_BREAK_BEFORE.test(textOf(unit)) || NO_BREAK_AFTER.test(textOf(last)))
    )
      last.push(...unit);
    else segments.push([...unit]);
  }
  return segments;
};

const normalize = (text: string) =>
  Array.from(text.replace(/\r\n?/g, '\n').replace(/\t/g, ' '))
    .filter((char) => char === '\n' || (char.codePointAt(0) ?? 0) >= 0x20)
    .join('');

const createTextLayout = (
  doc: PDFKit.PDFDocument,
  piecesOf: (text: string) => GlyphPiece[],
  blankLineFont: () => string,
) => {
  // https://github.com/foliojs/pdfkit/blob/v0.21.0/docs/text.md#text-measurements
  const runsOf = (pieces: GlyphPiece[], characterSpacing: number): Run[] =>
    pieces
      .reduce<{ font: string; text: string }[]>((runs, { char, font }) => {
        const last = runs.at(-1);
        if (last?.font === font) last.text += char;
        else runs.push({ font, text: char });
        return runs;
      }, [])
      .map((run) => ({
        ...run,
        width:
          doc.font(run.font).widthOfString(run.text, { characterSpacing }) +
          characterSpacing,
      }));
  const widthOf = (pieces: GlyphPiece[], characterSpacing: number) =>
    runsOf(pieces, characterSpacing).reduce((sum, run) => sum + run.width, 0);

  const lineOf = (pieces: GlyphPiece[], characterSpacing: number): Line => {
    const trimmed = [...pieces];
    while (trimmed.at(-1)?.char === ' ') trimmed.pop();
    const runs = runsOf(trimmed, characterSpacing);
    return {
      runs,
      width: runs.reduce((sum, run) => sum + run.width, 0),
      height: Math.max(
        ...runs.map((run) => doc.font(run.font).currentLineHeight(true)),
      ),
    };
  };

  const wrap = (pieces: GlyphPiece[], width: number, characterSpacing = 0) => {
    const lines: GlyphPiece[][] = [];
    let line: GlyphPiece[] = [];
    let lineWidth = 0;
    const place = (segment: GlyphPiece[]) => {
      const segmentWidth = widthOf(segment, characterSpacing);
      if (line.length > 0 && lineWidth + segmentWidth > width) {
        lines.push(line);
        line = [];
        lineWidth = 0;
      }
      if (line.length === 0 && isSpace(segment)) return;
      if (line.length === 0 && segmentWidth > width && segment.length > 1) {
        segment.forEach((piece) => place([piece]));
        return;
      }
      line.push(...segment);
      lineWidth += segmentWidth;
    };
    segmentsOf(pieces).forEach(place);
    if (line.length > 0) lines.push(line);
    return lines.map((entry) => lineOf(entry, characterSpacing));
  };

  const layout = (text: string, { width, characterSpacing }: TextStyle) => {
    const lines = text
      ? normalize(text)
          .split('\n')
          .flatMap((paragraph) => {
            const wrapped = wrap(piecesOf(paragraph), width, characterSpacing);
            return wrapped.length > 0
              ? wrapped
              : [
                  {
                    runs: [],
                    width: 0,
                    height: doc.font(blankLineFont()).currentLineHeight(true),
                  },
                ];
          })
      : [];
    return {
      lines,
      height: lines.reduce((sum, line) => sum + line.height, 0),
    };
  };

  const draw = (
    lines: Line[],
    x: number,
    top: number,
    { width, characterSpacing = 0, align = 'left' }: TextStyle,
  ) => {
    let y = top;
    for (const line of lines) {
      let cursor =
        align === 'right'
          ? x + width - line.width
          : align === 'center'
            ? x + (width - line.width) / 2
            : x;
      for (const run of line.runs) {
        doc
          .font(run.font)
          .text(run.text, cursor, y, { lineBreak: false, characterSpacing });
        cursor += run.width;
      }
      y += line.height;
    }
  };

  return { layout, draw };
};

const FONT_DIR = join(process.cwd(), 'assets', 'fonts');
export const REGULAR = 'Regular';
export const BOLD = 'Bold';
export const MENU_PDF_FONT_FAMILIES: Record<Language, string> = {
  en: 'NotoSansTC',
  ja: 'NotoSansJP',
  ko: 'NotoSansKR',
  'zh-CN': 'NotoSansSC',
  'zh-TW': 'NotoSansTC',
};
const FALLBACK_FONT_FAMILIES = [
  'NotoSansTC',
  'NotoSansSC',
  'NotoSansJP',
  'NotoSansKR',
];

export const BLUE_GREY: Cmyk = [62, 36, 31, 25];
export const INK: Cmyk = [80, 57, 50, 55];
export const MUTED: Cmyk = [67, 60, 58, 45];
const MILK_WHITE: Cmyk = [4, 3, 7, 0];

// https://github.com/YuanShuoHsu/biru-admin/blob/develop/docs/brand/README.md#配色
const LOGO_COLORS: Record<string, Cmyk> = {
  '#607A87': BLUE_GREY,
  '#FAF7F1': MILK_WHITE,
  '#CE9C61': [17, 40, 67, 7],
  '#B29D86': [33, 36, 47, 6],
  '#6A645E': [58, 52, 55, 30],
  '#504D4C': MUTED,
  '#E2C6BA': [13, 26, 27, 0],
  '#7F9A98': [53, 27, 36, 10],
  '#38444A': INK,
  '#C9A39A': [22, 38, 35, 5],
  '#FFFFFF': [0, 0, 0, 0],
};

type LogoShape =
  | {
      kind: 'path';
      d: string;
      x: number;
      y: number;
      fill: string;
      rule: PDFKit.Mixins.RuleValue;
    }
  | { kind: 'circle'; cx: number; cy: number; r: number; fill: string };

const attributeOf = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

let logoMark:
  { width: number; height: number; shapes: LogoShape[] } | undefined;
const loadLogoMark = () => {
  if (logoMark) return logoMark;

  const svg = readFileSync(
    join(process.cwd(), 'assets', 'brand', 'logo-mark.svg'),
    'utf8',
  );
  const [, , width, height] = attributeOf(svg, 'viewBox')
    .split(' ')
    .map(Number);
  const shapes = Array.from(
    svg.matchAll(/<(path|circle)\s[^>]*>/g),
    ([tag, kind]): LogoShape => {
      const fill = attributeOf(tag, 'fill');
      if (kind === 'circle')
        return {
          kind,
          cx: Number(attributeOf(tag, 'cx')),
          cy: Number(attributeOf(tag, 'cy')),
          r: Number(attributeOf(tag, 'r')),
          fill,
        };
      const [x, y] = /translate\(([^,]+),([^)]+)\)/
        .exec(attributeOf(tag, 'transform'))
        ?.slice(1)
        .map(Number) ?? [0, 0];
      return {
        kind: 'path',
        d: attributeOf(tag, 'd'),
        x,
        y,
        fill,
        rule:
          attributeOf(tag, 'fill-rule') === 'evenodd' ? 'even-odd' : 'non-zero',
      };
    },
  );
  logoMark = { width, height, shapes };
  return logoMark;
};

export const logoMarkHeight = (width: number) => {
  const logo = loadLogoMark();
  return (logo.height * width) / logo.width;
};

// https://github.com/foliojs/pdfkit/blob/v0.21.0/docs/vector.md#svg-paths
// https://github.com/foliojs/pdfkit/blob/v0.21.0/docs/vector.md#winding-rules
export const drawLogoMark = (
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  width: number,
) => {
  const logo = loadLogoMark();
  const scale = width / logo.width;
  doc.save().translate(x, y).scale(scale);
  for (const shape of logo.shapes) {
    const color = LOGO_COLORS[shape.fill];
    if (shape.kind === 'circle')
      doc.circle(shape.cx, shape.cy, shape.r).fill(color);
    else
      doc
        .save()
        .translate(shape.x, shape.y)
        .path(shape.d)
        .fill(color, shape.rule)
        .restore();
  }
  doc.restore();
};

export const mm = (value: number) => (value * 72) / 25.4;
export const px = (value: number) => value * 0.75;

// https://printtechnologies.org/standards/files/pdf-x-application-notes_v4-sep06.pdf
// https://printtechnologies.org/standards/files/technote5413.pdf
// https://registry.color.org/cmyk-registry/fogra39
const FOGRA39_OUTPUT_INTENT = {
  Type: 'OutputIntent',
  S: 'GTS_PDFX',
  OutputConditionIdentifier: new String('FOGRA39'),
  RegistryName: new String('http://www.color.org'),
  OutputCondition: new String(
    'Offset commercial and specialty printing according to ISO 12647-2, paper type 1 or 2 (gloss or matte coated offset, 115 g/m2), screen frequency 60/cm',
  ),
  Info: new String('ISO 12647-2:2004 / Amd 1'),
};
// PDFKit 會把字串型的 Info 值寫成 PDF 字串，PDF/X 的 Trapped 必須是名稱 /False
const TRAPPED_FALSE = {
  [Symbol.toStringTag]: 'PDFName',
  toString: () => '/False',
};

const fonts = new Map<string, { file: Buffer; glyphs: Font }>();
export const loadFont = (name: string) => {
  const cached = fonts.get(name);
  if (cached) return cached;

  const file = readFileSync(join(FONT_DIR, `${name}.ttf`));
  const font = { file, glyphs: createFont(file) as Font };
  fonts.set(name, font);
  return font;
};

export const createPdfDocument = (
  size: string,
  title: string,
  lang: Language,
) => {
  const createdAt = new Date();
  const doc = new PDFDocument({
    size,
    margin: 0,
    lang,
    pdfVersion: '1.4',
    info: {
      Title: title,
      CreationDate: createdAt,
      ModDate: createdAt,
      GTS_PDFXVersion: 'PDF/X-1a:2003',
      Trapped: TRAPPED_FALSE,
    } as PDFKit.DocumentInfo,
  });
  (
    doc as unknown as { _root: { data: Record<string, unknown> } }
  )._root.data.OutputIntents = [FOGRA39_OUTPUT_INTENT];

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const output = new Promise<Buffer>((resolve) =>
    doc.on('end', () => resolve(Buffer.concat(chunks))),
  );

  const preparePage = () => {
    const { width, height } = doc.page;
    const pageDictionary = doc.page.dictionary.data as Record<string, unknown>;
    pageDictionary.TrimBox = [0, 0, width, height];
    delete pageDictionary.UserUnit;
    doc.fillColor(MILK_WHITE).rect(0, 0, width, height).fill();
  };
  preparePage();
  doc.on('pageAdded', preparePage);

  return { doc, output };
};

export const createFontText = (
  doc: PDFKit.PDFDocument,
  lang: Language,
  unsupportedError: (text: string) => Error,
) => {
  // https://github.com/foliojs/pdfkit/blob/v0.21.0/docs/vector.md#color
  let weight = REGULAR;
  const style = (fontWeight: string, size: number, color: Cmyk) => {
    weight = fontWeight;
    doc.fontSize(size).fillColor(color);
  };
  const families = [
    ...new Set([MENU_PDF_FONT_FAMILIES[lang], ...FALLBACK_FONT_FAMILIES]),
  ];
  const registered = new Set<string>();
  const fontOf = (char: string) => {
    const codePoint = char.codePointAt(0) ?? 0;
    return families
      .map((family) => `${family}-${weight}`)
      .find((name) => loadFont(name).glyphs.hasGlyphForCodePoint(codePoint));
  };
  const register = (font: string) => {
    if (!registered.has(font)) {
      doc.registerFont(font, loadFont(font).file);
      registered.add(font);
    }
    return font;
  };

  const { layout, draw } = createTextLayout(
    doc,
    (text) => {
      const pieces = Array.from(text, (char) => ({
        char,
        font: fontOf(char),
      }));
      const unsupported = pieces.filter(({ font }) => !font);
      if (unsupported.length > 0)
        throw unsupportedError(
          [...new Set(unsupported.map(({ char }) => char))].join(' '),
        );

      return pieces.map(({ char, font = '' }) => ({
        char,
        font: register(font),
      }));
    },
    () => register(`${MENU_PDF_FONT_FAMILIES[lang]}-${weight}`),
  );

  return { style, layout, draw };
};
