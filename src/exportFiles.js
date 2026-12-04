/**
 * Dependency-free file generators for exports: a minimal OOXML workbook (.xlsx, ZIP with the STORE
 * method) and a PDF 1.4 with the shared report layout (header band, KPI tiles, filters, tables).
 * Both are pure and return a Uint8Array; only `downloadFile` touches the browser.
 */

// ---------------------------------------------------------------------------
// ZIP (STORE)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3) of a byte array, as an unsigned 32-bit number. */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
// Fixed DOS timestamp (1980-01-01 00:00) keeps the output deterministic.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;
const UTF8_FLAG = 0x0800;

/** ZIP archive (no compression) of `[{ name, data: Uint8Array | string }]`. */
export function buildZip(files) {
  const entries = files.map((file) => {
    const name = encoder.encode(file.name);
    const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    return { name, data, crc: crc32(data) };
  });
  const localSize = entries.reduce((sum, entry) => sum + 30 + entry.name.length + entry.data.length, 0);
  const centralSize = entries.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = (value) => { view.setUint16(pos, value, true); pos += 2; };
  const u32 = (value) => { view.setUint32(pos, value >>> 0, true); pos += 4; };
  const bytes = (value) => { out.set(value, pos); pos += value.length; };
  for (const entry of entries) {
    entry.offset = pos;
    u32(0x04034b50); u16(20); u16(UTF8_FLAG); u16(0); u16(DOS_TIME); u16(DOS_DATE);
    u32(entry.crc); u32(entry.data.length); u32(entry.data.length); u16(entry.name.length); u16(0);
    bytes(entry.name); bytes(entry.data);
  }
  const centralOffset = pos;
  for (const entry of entries) {
    u32(0x02014b50); u16(20); u16(20); u16(UTF8_FLAG); u16(0); u16(DOS_TIME); u16(DOS_DATE);
    u32(entry.crc); u32(entry.data.length); u32(entry.data.length); u16(entry.name.length);
    u16(0); u16(0); u16(0); u16(0); u32(0); u32(entry.offset);
    bytes(entry.name);
  }
  u32(0x06054b50); u16(0); u16(0); u16(entries.length); u16(entries.length);
  u32(centralSize); u32(centralOffset); u16(0);
  return out;
}

// ---------------------------------------------------------------------------
// XLSX
// ---------------------------------------------------------------------------

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** XML text escape; drops characters that XML 1.0 does not allow. */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Excel-safe, unique sheet names: no []:*?/\, at most 31 characters, never blank. */
export function sanitizeSheetNames(names) {
  const used = new Set();
  return names.map((raw, index) => {
    const base = String(raw ?? '').replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Hoja ${index + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Column letters of a 0-based index: 0 → A, 26 → AA. */
export function columnName(index) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function sheetXml({ rows = [], boldRows = [] }) {
  const bold = new Set(boldRows);
  const widths = [];
  const body = rows.map((row, rowIndex) => {
    const cells = (row || []).map((value, colIndex) => {
      if (value === null || value === undefined || value === '') return '';
      const ref = `${columnName(colIndex)}${rowIndex + 1}`;
      const style = bold.has(rowIndex) ? ' s="1"' : '';
      widths[colIndex] = Math.max(widths[colIndex] || 0, String(value).length);
      if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${style}><v>${value}</v></c>`;
      return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  const cols = widths.length
    ? `<cols>${Array.from(widths, (width, index) => `<col min="${index + 1}" max="${index + 1}" width="${Math.min(60, Math.max(8, (width || 0) + 2))}" customWidth="1"/>`).join('')}</cols>`
    : '';
  return `${XML_HEADER}<worksheet xmlns="${MAIN_NS}" xmlns:r="${REL_NS}">${cols}<sheetData>${body}</sheetData></worksheet>`;
}

const STYLES_XML = `${XML_HEADER}<styleSheet xmlns="${MAIN_NS}">`
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
  + '</styleSheet>';

/**
 * Minimal .xlsx workbook of `[{ name, rows: (string|number|null)[][], boldRows?: number[] }]`.
 * Text goes in inline strings, finite numbers in numeric cells; `boldRows` (0-based) use a bold font.
 */
export function buildXlsx(sheets) {
  const list = sheets.length ? sheets : [{ name: 'Hoja 1', rows: [] }];
  const names = sanitizeSheetNames(list.map((sheet) => sheet.name));
  const contentTypes = `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + list.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '</Types>';
  const rootRels = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook = `${XML_HEADER}<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets>`
    + names.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')
    + '</sheets></workbook>';
  const workbookRels = `${XML_HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + list.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${list.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`;
  return buildZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...list.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: sheetXml(sheet) })),
  ]);
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

const WIN_ANSI_EXTRA = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97], [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);

/** WinAnsiEncoding byte codes of a text; unsupported characters (emojis, CJK…) become '?'. */
export function toWinAnsi(text) {
  const codes = [];
  for (const char of String(text ?? '').replace(/[\t\r\n]+/g, ' ')) {
    const code = char.codePointAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) codes.push(code);
    else if (WIN_ANSI_EXTRA.has(code)) codes.push(WIN_ANSI_EXTRA.get(code));
    else codes.push(0x3f);
  }
  return codes;
}

/** PDF literal string body (ASCII only): escapes ( ) \ and writes non-ASCII bytes as octal. */
function pdfString(text) {
  return toWinAnsi(text).map((code) => {
    if (code === 0x28 || code === 0x29 || code === 0x5c) return `\\${String.fromCharCode(code)}`;
    if (code > 0x7e) return `\\${code.toString(8).padStart(3, '0')}`;
    return String.fromCharCode(code);
  }).join('');
}

// Helvetica advance widths (1/1000 em) for ASCII 32..126 (Adobe AFM).
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const BOLD_FACTOR = 1.08;

function charWidth(code) {
  if (code >= 0x20 && code <= 0x7e) return HELVETICA_WIDTHS[code - 0x20];
  if (code === 0x85 || code === 0x89 || code === 0x97) return 1000;
  if (code >= 0xc0) {
    // Accented letters share the width of their base letter.
    const base = String.fromCharCode(code).normalize('NFD').charCodeAt(0);
    if (base >= 0x20 && base <= 0x7e) return HELVETICA_WIDTHS[base - 0x20];
  }
  return 556;
}

/** Approximate rendered width (points) of a text in Helvetica (or Helvetica-Bold) at `size`. */
export function textWidth(text, size, bold = false) {
  const units = toWinAnsi(text).reduce((sum, code) => sum + charWidth(code), 0);
  return (units * size * (bold ? BOLD_FACTOR : 1)) / 1000;
}

/** Text cut with '…' so that it fits `maxWidth` points. */
export function fitText(text, maxWidth, size, bold = false) {
  const value = String(text ?? '').replace(/[\t\r\n]+/g, ' ');
  if (textWidth(value, size, bold) <= maxWidth) return value;
  const chars = Array.from(value);
  while (chars.length && textWidth(`${chars.join('')}…`, size, bold) > maxWidth) chars.pop();
  return chars.length ? `${chars.join('').trimEnd()}…` : '';
}

const PAGE_WIDTH = 842; // A4 landscape
const PAGE_HEIGHT = 595;
const MARGIN = 36;
const HEADER_HEIGHT = 58;
const FOOTER_SPACE = 30;
const TABLE_SIZE = 8;
const HEADER_ROW_HEIGHT = 18;
const ROW_HEIGHT = 15;
const CELL_PADDING = 5;
const TILE_HEIGHT = 46;
const TILE_GAP = 8;
const TILES_PER_ROW = 6;
const fmt = (value) => (Math.round(value * 100) / 100).toString();

/** Name shown in the header band of every PDF. */
export const PDF_APP_NAME = 'QE Operations Centre';
/** Note printed in the footer of every PDF page. */
export const PDF_FOOTER_NOTE = 'Confidencial – uso interno';
/** Text of the applied-filters box when no filter is applied. */
export const PDF_NO_FILTERS = 'Sin filtros: se incluyen todos los registros.';

// Brand colours of src/styles.css (--navy, --blue, --ink, --muted, --line), as PDF RGB triples.
const hex = (value) => [1, 3, 5].map((index) => fmt(parseInt(value.slice(index, index + 2), 16) / 255)).join(' ');
export const PDF_COLORS = {
  navy: hex('#122a4d'),
  blue: hex('#1268d5'),
  ink: hex('#1c2738'),
  muted: hex('#758196'),
  line: hex('#e8ecf2'),
  border: hex('#d5dee9'),
  white: '1 1 1',
  bandText: hex('#bcd6f7'),
  tile: hex('#f5f8fd'),
  zebra: hex('#f4f7fb'),
  panel: hex('#f8fafc'),
};

/** True for a cell that reads as a number (amounts, hours, percentages): it is right-aligned. */
export function isNumericCell(value) {
  return /^[-+]?\d[\d.,]*(\s?(%|€|h))?$/.test(String(value ?? '').trim());
}

/** Per column: true when every non-empty cell (at least one) is numeric. */
export function numericColumns(headers, rows) {
  return headers.map((_, index) => {
    const values = rows.map((row) => String(row[index] ?? '').trim()).filter(Boolean);
    return values.length > 0 && values.every(isNumericCell);
  });
}

function columnWidths(headers, rows, available) {
  const natural = headers.map((header, index) => {
    const widest = rows.reduce((max, row) => Math.max(max, textWidth(row[index] ?? '', TABLE_SIZE)), textWidth(header, TABLE_SIZE, true));
    return Math.min(available * 0.35, Math.max(24, widest + CELL_PADDING * 2));
  });
  const total = natural.reduce((sum, width) => sum + width, 0) || 1;
  return natural.map((width) => (width * available) / total);
}

/** `[label, value]` pairs laid out as "Label: value" runs that wrap within `maxWidth`. */
function flowPairs(items, maxWidth, size) {
  const lines = [[]];
  let x = 0;
  for (const [label, value] of items) {
    const labelText = `${label}:`;
    const valueText = fitText(String(value ?? ''), maxWidth * 0.6, size);
    const width = textWidth(labelText, size, true) + 4 + textWidth(valueText, size);
    if (x > 0 && x + width > maxWidth) { lines.push([]); x = 0; }
    lines.at(-1).push({ label: labelText, value: valueText, x });
    x += width + 22;
  }
  return lines;
}

/**
 * Page layout of a PDF document (pure; see buildPdf for the document shape). Every page gets the
 * header band (app name, title and subtitle), and the footer (confidentiality note and
 * "Página X de Y"). Returns `{ width, height, pages: [{ ops, texts }] }`: `ops` are the PDF content
 * operators and `texts` every text drawn (`{ text, x, y, size, bold, role }`), for tests.
 */
export function layoutPdf({ title = '', subtitle = '', blocks = [] }) {
  const pages = [];
  let page;
  let y;
  const contentWidth = PAGE_WIDTH - MARGIN * 2;
  const right = MARGIN + contentWidth;
  const bottom = MARGIN + FOOTER_SPACE;
  const fill = (color, x, top, width, height) => page.ops.push(`${color} rg ${fmt(x)} ${fmt(top - height)} ${fmt(width)} ${fmt(height)} re f`);
  const line = (color, x1, y1, x2, y2, width = 0.5) => page.ops.push(`${color} RG ${width} w ${fmt(x1)} ${fmt(y1)} m ${fmt(x2)} ${fmt(y2)} l S`);
  const text = (value, x, baseline, size, { bold = false, color = PDF_COLORS.ink, align = 'left', role = '' } = {}) => {
    const content = String(value ?? '');
    if (!content) return;
    const left = align === 'right' ? x - textWidth(content, size, bold) : align === 'center' ? x - textWidth(content, size, bold) / 2 : x;
    page.ops.push(`${color} rg BT /${bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${fmt(left)} ${fmt(baseline)} Tm (${pdfString(content)}) Tj ET`);
    page.texts.push({ text: content, x: left, y: baseline, size, bold, role });
  };
  const newPage = () => {
    page = { ops: [], texts: [] };
    pages.push(page);
    const top = PAGE_HEIGHT;
    fill(PDF_COLORS.navy, 0, top, PAGE_WIDTH, HEADER_HEIGHT);
    fill(PDF_COLORS.blue, 0, top - HEADER_HEIGHT, PAGE_WIDTH, 3);
    const subtitleWidth = subtitle ? Math.min(contentWidth / 3, textWidth(subtitle, 9)) : 0;
    text(PDF_APP_NAME.toUpperCase(), MARGIN, top - 22, 8, { bold: true, color: PDF_COLORS.bandText, role: 'app' });
    text(fitText(title, contentWidth - subtitleWidth - 24, 15, true), MARGIN, top - 43, 15, { bold: true, color: PDF_COLORS.white, role: 'title' });
    if (subtitle) text(fitText(subtitle, contentWidth / 3, 9), right, top - 43, 9, { color: PDF_COLORS.bandText, align: 'right', role: 'subtitle' });
    y = top - HEADER_HEIGHT - 3 - 20;
  };
  const ensure = (height) => { if (y - height < bottom) newPage(); };
  const heading = (value, size = 11) => {
    fill(PDF_COLORS.blue, MARGIN, y - 1, 3, size + 2);
    text(fitText(value, contentWidth - 10, size, true), MARGIN + 9, y - size + 1, size, { bold: true, color: PDF_COLORS.navy, role: 'heading' });
    y -= size + 10;
  };
  newPage();

  for (const block of blocks) {
    if (block.type === 'table') {
      const headers = (block.headers || []).map((header) => String(header ?? ''));
      const rows = (block.rows || []).map((row) => headers.map((_, index) => {
        const cell = row?.[index];
        return cell === null || cell === undefined ? '' : String(cell);
      }));
      const widths = columnWidths(headers, rows, contentWidth);
      const numeric = numericColumns(headers, rows);
      const drawCells = (cells, baseline, style) => {
        let x = MARGIN;
        cells.forEach((cell, index) => {
          const width = widths[index] || 0;
          const value = fitText(cell, width - CELL_PADDING * 2, TABLE_SIZE, style.bold);
          if (numeric[index]) text(value, x + width - CELL_PADDING, baseline, TABLE_SIZE, { ...style, align: 'right' });
          else text(value, x + CELL_PADDING, baseline, TABLE_SIZE, style);
          x += width;
        });
      };
      const drawHeader = () => {
        fill(PDF_COLORS.navy, MARGIN, y, contentWidth, HEADER_ROW_HEIGHT);
        drawCells(headers, y - HEADER_ROW_HEIGHT + 6, { bold: true, color: PDF_COLORS.white, role: 'table-header' });
        y -= HEADER_ROW_HEIGHT;
      };
      const startTable = (continued) => {
        if (block.heading) heading(continued ? `${block.heading} (continuación)` : block.heading);
        drawHeader();
      };
      // Keep the heading with the header row and at least one data row.
      ensure((block.heading ? 21 : 0) + HEADER_ROW_HEIGHT + ROW_HEIGHT + 4);
      startTable(false);
      if (rows.length === 0) {
        text(block.empty || 'Sin registros.', MARGIN + CELL_PADDING, y - ROW_HEIGHT + 5, TABLE_SIZE, { color: PDF_COLORS.muted, role: 'cell' });
        line(PDF_COLORS.line, MARGIN, y - ROW_HEIGHT, right, y - ROW_HEIGHT);
        y -= ROW_HEIGHT;
      }
      rows.forEach((row, index) => {
        if (y - ROW_HEIGHT < bottom) { newPage(); startTable(true); }
        if (index % 2 === 1) fill(PDF_COLORS.zebra, MARGIN, y, contentWidth, ROW_HEIGHT);
        drawCells(row, y - ROW_HEIGHT + 5, { color: PDF_COLORS.ink, role: 'cell' });
        line(PDF_COLORS.line, MARGIN, y - ROW_HEIGHT, right, y - ROW_HEIGHT);
        y -= ROW_HEIGHT;
      });
      y -= 16;
    } else if (block.type === 'kpis') {
      const items = block.items || [];
      if (!items.length) continue;
      if (block.heading) { ensure(21 + TILE_HEIGHT); heading(block.heading); }
      const perRow = Math.min(TILES_PER_ROW, items.length);
      const width = (contentWidth - TILE_GAP * (perRow - 1)) / perRow;
      for (let start = 0; start < items.length; start += perRow) {
        ensure(TILE_HEIGHT + TILE_GAP);
        items.slice(start, start + perRow).forEach(([label, value], index) => {
          const x = MARGIN + index * (width + TILE_GAP);
          fill(PDF_COLORS.border, x, y, width, TILE_HEIGHT);
          fill(PDF_COLORS.tile, x + 0.6, y - 0.6, width - 1.2, TILE_HEIGHT - 1.2);
          fill(PDF_COLORS.blue, x, y, 3, TILE_HEIGHT);
          text(fitText(label, width - 16, 7.5), x + 10, y - 15, 7.5, { color: PDF_COLORS.muted, role: 'kpi-label' });
          text(fitText(value ?? '', width - 16, 15, true), x + 10, y - 36, 15, { bold: true, color: PDF_COLORS.navy, role: 'kpi-value' });
        });
        y -= TILE_HEIGHT + TILE_GAP;
      }
      y -= 10;
    } else if (block.type === 'filters') {
      const items = block.items || [];
      const size = 9;
      const lines = items.length ? flowPairs(items, contentWidth - 24, size) : [];
      const height = 26 + Math.max(1, lines.length) * 14;
      ensure(height + 10);
      fill(PDF_COLORS.border, MARGIN, y, contentWidth, height);
      fill(PDF_COLORS.panel, MARGIN + 0.6, y - 0.6, contentWidth - 1.2, height - 1.2);
      text(block.heading || 'Filtros aplicados', MARGIN + 12, y - 16, 9, { bold: true, color: PDF_COLORS.navy, role: 'filters-heading' });
      let baseline = y - 31;
      if (!lines.length) text(block.empty || PDF_NO_FILTERS, MARGIN + 12, baseline, size, { color: PDF_COLORS.muted, role: 'filter' });
      for (const runs of lines) {
        for (const run of runs) {
          text(run.label, MARGIN + 12 + run.x, baseline, size, { bold: true, color: PDF_COLORS.ink, role: 'filter' });
          text(run.value, MARGIN + 12 + run.x + textWidth(run.label, size, true) + 4, baseline, size, { color: PDF_COLORS.ink, role: 'filter' });
        }
        baseline -= 14;
      }
      y -= height + 16;
    } else {
      const items = block.items || [];
      const lineHeight = 14;
      if (block.heading) { ensure(21 + lineHeight); heading(block.heading); }
      const labelWidth = Math.min(contentWidth / 3, Math.max(0, ...items.map(([label]) => textWidth(`${label}:`, 10, true))) + 8);
      for (const [label, value] of items) {
        ensure(lineHeight);
        text(`${label}:`, MARGIN, y - 10, 10, { bold: true, color: PDF_COLORS.ink });
        text(fitText(value ?? '', contentWidth - labelWidth, 10), MARGIN + labelWidth, y - 10, 10, { color: PDF_COLORS.ink });
        y -= lineHeight;
      }
      y -= 10;
    }
  }
  pages.forEach((current, index) => {
    page = current;
    line(PDF_COLORS.border, MARGIN, MARGIN + 13, right, MARGIN + 13);
    text(PDF_FOOTER_NOTE, MARGIN, MARGIN, 8, { color: PDF_COLORS.muted, role: 'footer-note' });
    text(fitText(title ? `${PDF_APP_NAME} · ${title}` : PDF_APP_NAME, contentWidth / 2, 8), PAGE_WIDTH / 2, MARGIN, 8, { color: PDF_COLORS.muted, align: 'center', role: 'footer-title' });
    text(`Página ${index + 1} de ${pages.length}`, right, MARGIN, 8, { color: PDF_COLORS.muted, align: 'right', role: 'page-number' });
  });
  return { width: PAGE_WIDTH, height: PAGE_HEIGHT, pages };
}

/**
 * PDF 1.4 (A4 landscape, Helvetica/Helvetica-Bold, WinAnsiEncoding) with the shared report layout
 * of layoutPdf: header band, KPI tiles, applied-filters box, tables with a styled header row
 * repeated on every page, zebra rows and right-aligned numbers, and a footer with the
 * confidentiality note and "Página X de Y". `blocks`:
 * `{ type: 'kpis', heading?, items: [[label, value]] }`,
 * `{ type: 'filters', heading?, items: [[label, value]], empty? }`,
 * `{ type: 'keyValue', heading?, items: [[label, value]] }` and
 * `{ type: 'table', heading?, headers, rows, empty? }`.
 */
export function buildPdf(document) {
  const { pages } = layoutPdf(document);
  const title = document?.title || '';
  // Objects: 1 catalog, 2 pages, 3-4 fonts, 5 info, then a page and its content per page.
  const objects = [];
  const pageIds = pages.map((_, index) => 6 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = `<< /Title (${pdfString(title)}) /Author (${pdfString(PDF_APP_NAME)}) /Producer (${pdfString(PDF_APP_NAME)}) >>`;
  pages.forEach((current, index) => {
    const stream = current.ops.join('\n');
    objects[pageIds[index]] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[index] + 1} 0 R >>`;
    objects[pageIds[index] + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  // Every character below is ASCII except the binary marker comment, so string offsets are byte offsets.
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i += 1) bytes[i] = out.charCodeAt(i);
  return bytes;
}

// ---------------------------------------------------------------------------
// Browser download
// ---------------------------------------------------------------------------

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PDF_MIME = 'application/pdf';

/** Saves `bytes` as `filename` through a temporary object URL (browser only). */
export function downloadFile(bytes, filename, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
