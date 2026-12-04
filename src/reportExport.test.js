import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPdf, buildXlsx } from './exportFiles.js';
import {
  cellText, exportTimestamp, extractReportExport, reportExportFilename, reportExportPdfDocument, reportExportSheets, slugify,
} from './reportExport.js';

// Minimal stand-in for DOM elements: only what extractReportExport reads.
function el(tagName, attrs = {}, ...kids) {
  const children = kids.flat().map((kid) => (typeof kid === 'string' ? { nodeType: 3, textContent: kid } : kid));
  const node = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    childNodes: children,
    children: children.filter((child) => child.nodeType === 1),
    classList: { contains: (name) => String(attrs.className || '').split(' ').includes(name) },
    getAttribute: (name) => attrs[name] ?? null,
    get textContent() { return children.map((child) => child.textContent).join(''); },
    ...(attrs.props || {}),
  };
  for (const child of node.children) child.parentElement = node;
  return node;
}

test('timestamps, slugs and file names', () => {
  assert.equal(exportTimestamp(new Date(2026, 11, 4, 9, 5)), '2026-12-04 09:05');
  assert.equal(slugify('Evolución mensual'), 'evolucion-mensual');
  assert.equal(slugify('  '), 'informe');
  assert.equal(reportExportFilename('Acuerdos Marco', '2026-12-04', 'xlsx'), 'informe-acuerdos-marco-2026-12-04.xlsx');
});

test('cell text joins separate elements and skips decorative ones', () => {
  const cell = el('td', {}, el('button', {}, '3'), el('span', { 'aria-hidden': 'true' }, el('i')), el('small', {}, '1.000 €'));
  assert.equal(cellText(cell), '3 · 1.000 €');
  assert.equal(cellText(el('td', {}, 'Curso ', 'libre')), 'Curso libre');
});

test('extracts title, counters, filters, chart bars and tables of a rendered report', () => {
  const select = el('select', { 'aria-label': 'Año' }, el('option', {}, '2025'), el('option', {}, '2026'));
  select.options = select.children.map((option) => ({ text: option.textContent }));
  select.selectedIndex = 1;
  const root = el('div', {},
    el('div', { className: 'report-shell-actions', 'data-export': 'skip' }, el('button', {}, 'Exportar')),
    el('section', {},
      el('div', { className: 'report-block-heading' }, el('h2', {}, 'Evolución mensual'), el('div', { className: 'report-controls' }, el('label', { className: 'filter-select' }, el('span', {}, 'Año'), select))),
      el('div', { className: 'report-figures' },
        el('button', { className: 'report-figure-button' }, el('span', {}, 'Activos'), el('strong', {}, '4')),
        el('div', {}, el('span', {}, 'Importe'), el('strong', {}, '1.000 €'), el('small', {}, 'QE'))),
      el('div', { className: 'panel-card' }, el('h3', {}, 'Por estado'), el('div', { className: 'bar-chart' },
        el('button', { className: 'bar-row' }, el('span', {}, 'En curso'), el('div', { className: 'bar-track', 'aria-hidden': 'true' }), el('strong', {}, '2')))),
      el('table', { className: 'report-table' },
        el('caption', {}, 'Por cliente'),
        el('thead', {}, el('tr', {}, el('th', {}, 'Cliente'), el('th', {}, 'Acuerdos'))),
        el('tbody', {}, el('tr', {}, el('td', {}, el('button', {}, 'Acme')), el('td', {}, '2'))),
        el('tfoot', {}, el('tr', {}, el('th', {}, 'Total'), el('td', {}, '2')))),
      el('table', {}, el('caption', {}, 'Vacía'), el('thead', {}, el('tr', {}, el('th', {}, 'A'))), el('tbody', {}, el('tr', {}, el('td', { className: 'report-empty' }, 'Sin registros.'))))));
  const report = extractReportExport(root, { generatedAt: '2026-12-04 10:00' });
  assert.equal(report.title, 'Evolución mensual');
  assert.deepEqual(report.counters, [['Activos', '4'], ['Importe', '1.000 € (QE)']]);
  assert.deepEqual(report.filters, [['Año', '2026']]);
  assert.deepEqual(report.tables, [
    { heading: 'Por estado', headers: ['Por estado', 'Total'], rows: [['En curso', '2']] },
    { heading: 'Por cliente', headers: ['Cliente', 'Acuerdos'], rows: [['Acme', '2'], ['Total', '2']] },
    { heading: 'Vacía', headers: ['A'], rows: [] },
  ]);
  assert.equal(extractReportExport(root, { title: 'Informe · Evolución mensual' }).title, 'Informe · Evolución mensual');
});

test('sheets and PDF document carry the same counters, filters and tables', () => {
  const report = {
    title: 'Informe · Acuerdos Marco', generatedAt: '2026-12-04 10:00', counters: [['Activos', '4']], filters: [['Año', '2026']],
    tables: [{ heading: 'Por cliente', headers: ['Cliente', 'Acuerdos'], rows: [['Acme', '2'], ['Beta']] }],
  };
  const sheets = reportExportSheets(report);
  assert.deepEqual(sheets[0], { name: 'Resumen', rows: [['Informe · Acuerdos Marco'], ['Generado', '2026-12-04 10:00'], [], ['Activos', 4], [], ['Filtros aplicados'], ['Año', '2026']], boldRows: [0] });
  assert.deepEqual(sheets[1], { name: 'Por cliente', rows: [['Cliente', 'Acuerdos'], ['Acme', 2], ['Beta', '']], boldRows: [0] });
  const pdf = reportExportPdfDocument(report);
  assert.equal(pdf.subtitle, 'Generado el 2026-12-04 10:00');
  assert.deepEqual(pdf.blocks.map((block) => block.type), ['kpis', 'filters', 'table']);
  assert.deepEqual(pdf.blocks[0].items, [['Activos', '4']]);
  assert.deepEqual(pdf.blocks[1], { type: 'filters', heading: 'Filtros aplicados', items: [['Año', '2026']] });
  assert.deepEqual(reportExportPdfDocument({ title: 'Vacío' }).blocks, [{ type: 'filters', heading: 'Filtros aplicados', items: [] }], 'the filters box is always shown');
  assert.deepEqual(pdf.blocks[2].rows, [['Acme', '2'], ['Beta', '']]);
  assert.ok(buildXlsx(sheets).length > 0);
  assert.ok(buildPdf(pdf).length > 0);
  assert.deepEqual(reportExportSheets({ title: 'Vacío' }).map((sheet) => sheet.name), ['Resumen']);
});
