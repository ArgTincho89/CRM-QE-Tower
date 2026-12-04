/**
 * "Exportar" of the "Informes" views (Excel and PDF). A report export is a plain object
 * `{ title, generatedAt, counters, filters, tables }`:
 * - `counters` and `filters` are `[label, value]` pairs (filters only list the applied ones);
 * - `tables` are `{ heading, headers, rows }`.
 * The builders below turn it into the sheets of `buildXlsx` and the document of `buildPdf`
 * (src/exportFiles.js). `extractReportExport` reads it from the rendered view, so every report
 * tab exports exactly the figures, charts and tables it shows. No browser globals are used.
 */

const pad2 = (value) => String(value).padStart(2, '0');

/** Local 'YYYY-MM-DD HH:MM' of a Date, as shown in the export header. */
export function exportTimestamp(now = new Date()) {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

/** Lowercase ASCII slug of a title, for file names ("Informe mensual" → "informe-mensual"). */
export function slugify(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'informe';
}

/** "informe-<slug of the title>-YYYY-MM-DD.<extension>". */
export function reportExportFilename(title, today, extension) {
  return `informe-${slugify(title)}-${today}.${extension}`;
}

/** Cell value for a workbook: whole numbers written without separators become numbers. */
function sheetCell(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  const text = String(value ?? '');
  return /^-?\d{1,15}$/.test(text) ? Number(text) : text;
}

/** Every row as long as the header (or the longest row), so PDF columns always line up. */
function normalizeTable(table) {
  const headers = (table.headers || []).map((header) => String(header ?? ''));
  const rows = (table.rows || []).map((row) => (row || []).map((cell) => (cell === null || cell === undefined ? '' : cell)));
  const width = Math.max(headers.length, ...rows.map((row) => row.length), 0);
  const pad = (list) => [...list, ...Array(Math.max(0, width - list.length)).fill('')];
  return { heading: String(table.heading ?? ''), headers: pad(headers), rows: rows.map(pad) };
}

/**
 * Workbook sheets of a report export: "Resumen" (title, generation time, counters and applied
 * filters) and one sheet per table, named after its heading, with a bold header row.
 */
export function reportExportSheets(report) {
  const counters = report.counters || [];
  const filters = report.filters || [];
  const resumen = [
    [report.title || ''],
    ['Generado', report.generatedAt || ''],
    ...(counters.length ? [[], ...counters.map(([label, value]) => [label, sheetCell(value)])] : []),
    ...(filters.length ? [[], ['Filtros aplicados'], ...filters] : []),
  ];
  const sheets = [{ name: 'Resumen', rows: resumen, boldRows: [0] }];
  (report.tables || []).forEach((raw, index) => {
    const table = normalizeTable(raw);
    sheets.push({ name: table.heading || `Tabla ${index + 1}`, rows: [table.headers, ...table.rows.map((row) => row.map(sheetCell))], boldRows: [0] });
  });
  return sheets;
}

/**
 * PDF document of a report export (shared layout of buildPdf): counters as KPI tiles, the applied
 * filters box (always shown, "Sin filtros…" when empty), then every table under its heading.
 */
export function reportExportPdfDocument(report) {
  const counters = report.counters || [];
  const filters = report.filters || [];
  return {
    title: report.title || '',
    subtitle: `Generado el ${report.generatedAt || ''}`,
    blocks: [
      ...(counters.length ? [{ type: 'kpis', items: counters.map(([label, value]) => [label, String(value ?? '')]) }] : []),
      { type: 'filters', heading: 'Filtros aplicados', items: filters },
      ...(report.tables || []).map((raw) => {
        const table = normalizeTable(raw);
        return { type: 'table', heading: table.heading, headers: table.headers, rows: table.rows.map((row) => row.map((cell) => String(cell))) };
      }),
    ],
  };
}

// ---------------------------------------------------------------------------
// Reading the export from the rendered view
// ---------------------------------------------------------------------------

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const elementChildren = (node) => [...(node?.children || [])];
const hasClass = (node, name) => Boolean(node?.classList?.contains?.(name));
const tagOf = (node) => String(node?.tagName || '').toUpperCase();
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** Depth-first search for the first descendant matching `test` (the node itself excluded). */
function findFirst(node, test) {
  for (const child of elementChildren(node)) {
    if (test(child)) return child;
    const found = findFirst(child, test);
    if (found) return found;
  }
  return null;
}

function findAll(node, test, found = []) {
  for (const child of elementChildren(node)) {
    if (test(child)) found.push(child);
    else findAll(child, test, found);
  }
  return found;
}

/**
 * Visible text of a cell: decorative parts (aria-hidden) are skipped and separate elements are
 * joined with " · ", so "3" plus an amount below it reads "3 · 1.000 €" instead of "31.000 €".
 */
export function cellText(node) {
  if (!node) return '';
  if (node.nodeType === TEXT_NODE) return clean(node.textContent);
  if (node.getAttribute?.('aria-hidden') === 'true') return '';
  const children = [...(node.childNodes || [])];
  if (children.length === 0) return clean(node.textContent);
  const parts = children.map((child) => (child.nodeType === ELEMENT_NODE || child.nodeType === TEXT_NODE ? cellText(child) : '')).filter(Boolean);
  const textOnly = children.every((child) => child.nodeType === TEXT_NODE);
  return parts.join(textOnly ? ' ' : ' · ');
}

function tableExport(table) {
  const caption = findFirst(table, (node) => tagOf(node) === 'CAPTION');
  const rows = findAll(table, (node) => tagOf(node) === 'TR');
  const cellsOf = (row) => elementChildren(row).filter((cell) => ['TH', 'TD'].includes(tagOf(cell)));
  const headerRow = rows.find((row) => tagOf(row.parentElement) === 'THEAD') || null;
  const body = rows.filter((row) => row !== headerRow && !cellsOf(row).some((cell) => hasClass(cell, 'report-empty')));
  return {
    heading: clean(caption?.textContent),
    headers: headerRow ? cellsOf(headerRow).map(cellText) : [],
    rows: body.map((row) => cellsOf(row).map(cellText)),
  };
}

/** `[label, value]` of a figure: its first <span> is the label, <strong> the value, <small> a detail. */
function figurePair(figure) {
  const label = findFirst(figure, (node) => tagOf(node) === 'SPAN');
  const value = findFirst(figure, (node) => tagOf(node) === 'STRONG');
  const detail = findFirst(figure, (node) => tagOf(node) === 'SMALL');
  if (!label && !value) return null;
  const text = clean(value?.textContent);
  return [clean(label?.textContent), detail ? `${text} (${clean(detail.textContent)})` : text];
}

/** Bars of a chart card as a two-column table (label, figure). */
function barsTable(card) {
  const heading = clean(findFirst(card, (node) => tagOf(node) === 'H3')?.textContent);
  const rows = findAll(card, (node) => hasClass(node, 'bar-row') || tagOf(node) === 'LI').map((row) => {
    const label = findFirst(row, (node) => tagOf(node) === 'SPAN');
    const value = findFirst(row, (node) => tagOf(node) === 'STRONG') || elementChildren(row).at(-1);
    return [clean(label?.textContent), clean(value?.textContent)];
  }).filter(([label]) => label);
  return rows.length ? { heading, headers: [heading || 'Elemento', 'Total'], rows } : null;
}

/** `[label, selected option]` of every filter select of the view. */
function selectFilters(root) {
  return findAll(root, (node) => tagOf(node) === 'SELECT').map((select) => {
    const label = clean(findFirst(select.parentElement, (node) => tagOf(node) === 'SPAN')?.textContent) || clean(select.getAttribute?.('aria-label'));
    const option = select.options?.[select.selectedIndex];
    return [label, clean(option?.text ?? option?.textContent ?? select.value)];
  }).filter(([label, value]) => label && value);
}

/**
 * Report export of a rendered "Informes" view: its first <h2> is the title, `.report-figures` and
 * `.report-metrics` give the counters, chart cards (`.panel-card` with bars) and <table>s give the
 * tables, in document order, and the selects give the applied filters. Elements marked
 * `data-export="skip"` are ignored.
 */
export function extractReportExport(root, { title = '', generatedAt = exportTimestamp() } = {}) {
  const counters = [];
  const tables = [];
  const visit = (node) => {
    for (const child of elementChildren(node)) {
      if (child.getAttribute?.('data-export') === 'skip') continue;
      if (tagOf(child) === 'TABLE') {
        const table = tableExport(child);
        if (table.headers.length || table.rows.length) tables.push(table);
      } else if (hasClass(child, 'report-figures') || hasClass(child, 'report-metrics')) {
        for (const figure of elementChildren(child)) {
          const pair = figurePair(figure);
          if (pair) counters.push(pair);
        }
      } else if (hasClass(child, 'panel-card') && findFirst(child, (node) => hasClass(node, 'bar-row') || tagOf(node) === 'LI')) {
        const table = barsTable(child);
        if (table) tables.push(table);
      } else {
        visit(child);
      }
    }
  };
  visit(root);
  const heading = clean(findFirst(root, (node) => tagOf(node) === 'H2')?.textContent);
  return { title: title || heading || 'Informe', generatedAt, counters, filters: selectFilters(root), tables };
}
