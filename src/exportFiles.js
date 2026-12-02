/**
 * Dependency-free file generators for exports: a minimal OOXML workbook (.xlsx, ZIP with the STORE
 * method) and a minimal PDF 1.4 with tables. Both are pure and return a Uint8Array; only
 * `downloadFile` touches the browser.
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
const FOOTER_SPACE = 28;
const TABLE_SIZE = 8;
const ROW_HEIGHT = 14;
const CELL_PADDING = 4;
const fmt = (value) => (Math.round(value * 100) / 100).toString();

function columnWidths(headers, rows, available) {
  const natural = headers.map((header, index) => {
    const widest = rows.reduce((max, row) => Math.max(max, textWidth(row[index] ?? '', TABLE_SIZE)), textWidth(header, TABLE_SIZE, true));
    return Math.min(available * 0.35, Math.max(24, widest + CELL_PADDING * 2));
  });
  const total = natural.reduce((sum, width) => sum + width, 0) || 1;
  return natural.map((width) => (width * available) / total);
}

/**
 * Minimal PDF 1.4 (A4 landscape, Helvetica/Helvetica-Bold, WinAnsiEncoding). `blocks`:
 * `{ type: 'keyValue', heading?, items: [[label, value]] }` and
 * `{ type: 'table', heading?, headers, rows }`. Tables paginate automatically repeating the header
 * row; every page gets "Página X de Y".
 */
export function buildPdf({ title = '', subtitle = '', blocks = [] }) {
  const pages = [];
  let ops;
  let y;
  const contentWidth = PAGE_WIDTH - MARGIN * 2;
  const bottom = MARGIN + FOOTER_SPACE;
  const newPage = () => { ops = []; pages.push(ops); y = PAGE_HEIGHT - MARGIN; };
  const text = (value, x, baseline, size, bold = false) => ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf 1 0 0 1 ${fmt(x)} ${fmt(baseline)} Tm (${pdfString(value)}) Tj ET`);
  const ensure = (height) => { if (y - height < bottom) newPage(); };
  newPage();
  if (title) { text(fitText(title, contentWidth, 16, true), MARGIN, y - 16, 16, true); y -= 24; }
  if (subtitle) { text(fitText(subtitle, contentWidth, 10), MARGIN, y - 10, 10); y -= 18; }
  for (const block of blocks) {
    if (block.type === 'table') {
      const headers = block.headers || [];
      const rows = (block.rows || []).map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))));
      const widths = columnWidths(headers, rows, contentWidth);
      const drawRow = (cells, bold) => {
        if (bold) ops.push(`0.91 0.94 0.97 rg ${fmt(MARGIN)} ${fmt(y - ROW_HEIGHT)} ${fmt(contentWidth)} ${ROW_HEIGHT} re f 0 g`);
        let x = MARGIN;
        cells.forEach((cell, index) => {
          const width = widths[index] || 0;
          const value = fitText(cell, width - CELL_PADDING * 2, TABLE_SIZE, bold);
          if (value) text(value, x + CELL_PADDING, y - ROW_HEIGHT + 4, TABLE_SIZE, bold);
          x += width;
        });
        ops.push(`0.82 G 0.5 w ${fmt(MARGIN)} ${fmt(y - ROW_HEIGHT)} m ${fmt(MARGIN + contentWidth)} ${fmt(y - ROW_HEIGHT)} l S 0 G`);
        y -= ROW_HEIGHT;
      };
      // Keep the heading with the header row and at least one data row.
      ensure((block.heading ? 22 : 0) + ROW_HEIGHT * 2 + 6);
      y -= 6;
      if (block.heading) { text(block.heading, MARGIN, y - 12, 12, true); y -= 20; }
      drawRow(headers, true);
      for (const row of rows) {
        if (y - ROW_HEIGHT < bottom) { newPage(); drawRow(headers, true); }
        drawRow(row, false);
      }
      y -= 10;
    } else {
      const items = block.items || [];
      const lineHeight = 14;
      ensure((block.heading ? 18 : 0) + lineHeight);
      if (block.heading) { text(block.heading, MARGIN, y - 11, 11, true); y -= 17; }
      const labelWidth = Math.min(contentWidth / 3, Math.max(0, ...items.map(([label]) => textWidth(`${label}:`, 10, true))) + 8);
      for (const [label, value] of items) {
        ensure(lineHeight);
        text(`${label}:`, MARGIN, y - 10, 10, true);
        text(fitText(value ?? '', contentWidth - labelWidth, 10), MARGIN + labelWidth, y - 10, 10);
        y -= lineHeight;
      }
      y -= 8;
    }
  }
  pages.forEach((pageOps, index) => {
    const label = `Página ${index + 1} de ${pages.length}`;
    pageOps.push(`0.4 g BT /F1 8 Tf 1 0 0 1 ${fmt((PAGE_WIDTH - textWidth(label, 8)) / 2)} ${MARGIN} Tm (${pdfString(label)}) Tj ET 0 g`);
  });

  // Objects: 1 catalog, 2 pages, 3-4 fonts, 5 info, then a page and its content per page.
  const objects = [];
  const pageIds = pages.map((_, index) => 6 + index * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  objects[5] = `<< /Title (${pdfString(title)}) /Producer (CRM QE Tower) >>`;
  pages.forEach((pageOps, index) => {
    const stream = pageOps.join('\n');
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
