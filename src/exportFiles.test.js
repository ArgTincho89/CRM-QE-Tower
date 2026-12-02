import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPdf, buildXlsx, columnName, crc32, fitText, sanitizeSheetNames, textWidth, toWinAnsi } from './exportFiles.js';

// Synthetic data only.
const decoder = new TextDecoder();
const latin1 = (bytes) => Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

/** Entries of a STORE zip, read from its local headers and checked against the central directory. */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = [];
  let pos = 0;
  while (view.getUint32(pos, true) === 0x04034b50) {
    const method = view.getUint16(pos + 8, true);
    const crc = view.getUint32(pos + 14, true);
    const compressed = view.getUint32(pos + 18, true);
    const size = view.getUint32(pos + 22, true);
    const nameLength = view.getUint16(pos + 26, true);
    const extraLength = view.getUint16(pos + 28, true);
    const name = decoder.decode(bytes.subarray(pos + 30, pos + 30 + nameLength));
    const start = pos + 30 + nameLength + extraLength;
    const data = bytes.subarray(start, start + compressed);
    entries.push({ name, method, crc, compressed, size, data, offset: pos });
    pos = start + compressed;
  }
  const eocd = bytes.length - 22;
  assert.equal(view.getUint32(eocd, true), 0x06054b50, 'end of central directory record');
  assert.equal(view.getUint16(eocd + 10, true), entries.length);
  const centralOffset = view.getUint32(eocd + 16, true);
  assert.equal(centralOffset, pos, 'central directory follows the last entry');
  assert.equal(view.getUint32(eocd + 12, true), eocd - centralOffset, 'central directory size');
  let central = centralOffset;
  for (const entry of entries) {
    assert.equal(view.getUint32(central, true), 0x02014b50);
    assert.equal(view.getUint32(central + 16, true), entry.crc);
    assert.equal(view.getUint32(central + 42, true), entry.offset, `local header offset of ${entry.name}`);
    central += 46 + view.getUint16(central + 28, true);
  }
  return entries;
}

test('crc32 matches the reference value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test('xlsx is a valid STORE zip with the workbook parts, inline strings, numbers and escaping', () => {
  const bytes = buildXlsx([
    { name: 'Resumen', rows: [['Título', 'Valor'], ['Personas <certificadas> & "más"', 5], [], [null, 'Niño']], boldRows: [0] },
    { name: 'Detalle/2026', rows: [['A']] },
  ]);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'PK signature');
  const entries = readZip(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), [
    '[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml',
  ]);
  for (const entry of entries) {
    assert.equal(entry.method, 0, `${entry.name} is stored`);
    assert.equal(entry.size, entry.compressed);
    assert.equal(entry.crc, crc32(entry.data), `CRC32 of ${entry.name}`);
  }
  const file = (name) => decoder.decode(entries.find((entry) => entry.name === name).data);
  const sheet = file('xl/worksheets/sheet1.xml');
  assert.match(sheet, /<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Título<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">Personas &lt;certificadas&gt; &amp; &quot;más&quot;<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B2"><v>5<\/v><\/c>/);
  assert.match(sheet, /<c r="B4" t="inlineStr"><is><t xml:space="preserve">Niño<\/t>/);
  assert.ok(!sheet.includes('r="A4"'), 'empty cells are skipped');
  const workbook = file('xl/workbook.xml');
  assert.match(workbook, /<sheet name="Resumen" sheetId="1" r:id="rId1"\/>/);
  assert.match(workbook, /<sheet name="Detalle 2026" sheetId="2" r:id="rId2"\/>/);
  assert.match(file('[Content_Types].xml'), /\/xl\/worksheets\/sheet2\.xml/);
  assert.match(file('xl/_rels/workbook.xml.rels'), /Id="rId3"[^>]*Target="styles\.xml"/);
  assert.match(file('xl/styles.xml'), /<font><b\/>/);
});

test('sheet names are sanitized, truncated, unique and never blank; columns get letters', () => {
  const names = sanitizeSheetNames(['a'.repeat(40), 'a'.repeat(40), 'x[1]:*?/\\', '']);
  assert.equal(names[0].length, 31);
  assert.notEqual(names[0], names[1]);
  assert.ok(names[1].length <= 31);
  assert.ok(!/[[\]:*?/\\]/.test(names[2]));
  assert.equal(names[3], 'Hoja 4');
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(columnName), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
});

test('WinAnsi encoding keeps Spanish characters and replaces unsupported ones; text is cut to fit', () => {
  assert.deepEqual(toWinAnsi('ñáéíóúüÑ¿¡€…'), [0xf1, 0xe1, 0xe9, 0xed, 0xf3, 0xfa, 0xfc, 0xd1, 0xbf, 0xa1, 0x80, 0x85]);
  assert.deepEqual(toWinAnsi('a😀b'), [0x61, 0x3f, 0x62], 'an emoji becomes a single "?"');
  assert.ok(textWidth('WWW', 10) > textWidth('iii', 10));
  const cut = fitText('Una nota muy larga que no cabe en la columna', 60, 8);
  assert.ok(cut.endsWith('…'));
  assert.ok(textWidth(cut, 8) <= 60);
  assert.equal(fitText('Corto', 60, 8), 'Corto');
});

function parsePdf(text) {
  const startxref = Number(/startxref\n(\d+)\n%%EOF\s*$/.exec(text)[1]);
  assert.ok(text.startsWith('xref', startxref), 'startxref points at the xref table');
  const [, first, count] = /^xref\n(\d+) (\d+)\n/.exec(text.slice(startxref));
  const lines = text.slice(startxref).split('\n').slice(2, 2 + Number(count));
  assert.equal(Number(first), 0);
  assert.equal(lines[0], '0000000000 65535 f ');
  lines.slice(1).forEach((line, index) => {
    const offset = Number(line.slice(0, 10));
    assert.ok(text.startsWith(`${index + 1} 0 obj`, offset), `object ${index + 1} at byte ${offset}`);
  });
  for (const match of text.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = match.index + match[0].length;
    assert.ok(text.startsWith('\nendstream', start + Number(match[1])), 'exact stream length');
  }
}

test('pdf has a valid header, trailer and xref offsets that point at their objects', () => {
  const bytes = buildPdf({
    title: 'Certificaciones por talento',
    subtitle: 'Generado el 2026-01-02 09:05',
    blocks: [
      { type: 'keyValue', items: [['Personas certificadas', 3], ['Registros mostrados', '5 de 9']] },
      { type: 'table', heading: 'Resumen por talento', headers: ['Nº', 'Talento', 'Total'], rows: [[1, 'Iñaki Núñez (QA) \\ test', 2], [2, 'Ana 😀', 0]] },
    ],
  });
  assert.ok(bytes instanceof Uint8Array);
  const text = latin1(bytes);
  assert.ok(text.startsWith('%PDF-'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  parsePdf(text);
  assert.match(text, /\/BaseFont \/Helvetica \/Encoding \/WinAnsiEncoding/);
  assert.match(text, /\/BaseFont \/Helvetica-Bold \/Encoding \/WinAnsiEncoding/);
  assert.match(text, /\/MediaBox \[0 0 842 595\]/, 'A4 landscape');
  assert.ok(text.includes('(I\\361aki N\\372\\361ez \\(QA\\) \\\\ test) Tj'), 'accents in WinAnsi octal; ( ) \\ escaped');
  assert.ok(text.includes('(Ana ?) Tj'), 'unsupported characters become ?');
  assert.ok(text.includes('(P\\341gina 1 de 1) Tj'));
  assert.match(text, /\/Count 1 >>/);
});

test('pdf tables paginate, repeating the header row and numbering every page', () => {
  const rows = Array.from({ length: 120 }, (_, index) => [`Talento ${index + 1}`, 'Certificación', 'Obtenida']);
  const text = latin1(buildPdf({ title: 'Detalle', blocks: [{ type: 'table', heading: 'Detalle de certificaciones', headers: ['Talento', 'Certificación', 'Estado'], rows }] }));
  const pages = Number(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/.exec(text)[1]);
  assert.ok(pages >= 3, `120 rows need several pages (got ${pages})`);
  assert.equal((text.match(/\/Type \/Page /g) || []).length, pages);
  assert.equal((text.match(/\(Talento\) Tj/g) || []).length, pages, 'header row repeated on every page');
  assert.ok(text.includes(`(P\\341gina ${pages} de ${pages}) Tj`));
  assert.ok(text.includes('(Talento 120) Tj'));
  parsePdf(text);
});
