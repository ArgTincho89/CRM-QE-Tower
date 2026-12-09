import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildCalendarEvents, CALENDAR_EVENT_TYPES } from './calendar.js';
import { DEFAULT_PROJECT_TAB, DEFAULT_REPORT_TAB, PROJECT_TABS, REPORT_TABS, isProjectTab, isReportTab } from './navigation.js';
import {
  DELIVERY_TARGETS, DELIVERY_TYPES, NAQ_LEVELS, PROJECT_TYPES, normalizeDeliveryTarget, normalizeNaq, projectOptionLabel, validateDeliveryProjectForm,
} from './people.js';
import { loadProjectTab, loadReportTab, saveProjectTab, saveReportTab } from './preferences.js';

// Synthetic data only: "Proyectos" catalogs, calendar events and tab preferences.
test('project catalogs follow the Quality Gates model', () => {
  assert.equal(PROJECT_TYPES.length, 15);
  assert.equal(PROJECT_TYPES[3], 'Hotfix / Emergencia (QG-Exprés)');
  assert.deepEqual(NAQ_LEVELS, ['Bajo', 'Medio', 'Alto']);
  assert.deepEqual(DELIVERY_TARGETS, ['Tradicional', 'Integrado', 'Continuo']);
  assert.deepEqual(DELIVERY_TYPES, ['LOB', 'Otra LOB', 'Propio']);
});

test('NAQ and delivery target accept legacy English values and keep unknown ones', () => {
  assert.equal(normalizeNaq('Medium'), 'Medio');
  assert.equal(normalizeNaq(' alto '), 'Alto');
  assert.equal(normalizeNaq(''), '');
  assert.equal(normalizeNaq('N/A'), 'N/A');
  assert.equal(normalizeDeliveryTarget('Continuos'), 'Continuo');
  assert.equal(normalizeDeliveryTarget('Traditional'), 'Tradicional');
  assert.equal(normalizeDeliveryTarget('integrado'), 'Integrado');
  assert.equal(normalizeDeliveryTarget(null), '');
});

test('legacy NAQ option values display in Spanish without changing their stored codes', () => {
  assert.equal(projectOptionLabel('Performance'), 'Rendimiento');
  assert.equal(projectOptionLabel('QA Support'), 'Soporte QA');
  assert.equal(projectOptionLabel('In Progress'), 'En curso');
  assert.equal(projectOptionLabel('New custom value'), 'New custom value');
});

test('delivery project form needs a name and a client and dates in order', () => {
  assert.deepEqual(Object.keys(validateDeliveryProjectForm({ name: ' ', clientId: '' })).sort(), ['clientId', 'name']);
  assert.equal(validateDeliveryProjectForm({ name: 'P', clientId: 'c', startDate: '2026-02-01', endDate: '2026-01-01' }).endDate, 'La fecha fin no puede ser anterior a la fecha inicio.');
  assert.deepEqual(validateDeliveryProjectForm({ name: 'P', clientId: 'c', startDate: '2026-01-01', endDate: '2026-01-01' }), {});
});

test('delivery project UI exposes optional opportunity and EUR fields and wires the active badge', () => {
  const page = readFileSync(new URL('./ProjectsPage.jsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8');
  assert.match(page, /id: 'opportunityId', label: 'Oportunidad', type: 'select'/);
  assert.match(page, /id: 'soldAmount', label: 'Importe vendido', type: 'money'/);
  assert.match(page, /id: 'actualCost', label: 'Coste real', type: 'money'/);
  assert.match(page, /label: 'Oportunidad', value: projectOpportunityLabel/);
  assert.match(page, /label: 'Importe vendido', value: projectMoney\(detail\.soldAmount\)/);
  assert.match(page, /label: 'Coste real', value: projectMoney\(detail\.actualCost\)/);
  assert.match(app, /projects: countActiveDeliveryProjects\(deliveryProjects\)/);
  assert.match(app, /<ProjectsPage[^>]+opportunities=\{opportunities\}/);
});

test('both Projects tables render their object titles in bold without changing sort values', () => {
  const page = readFileSync(new URL('./ProjectsPage.jsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.equal((page.match(/const titleColumn = \(id, label\) => \(\{ id, label, value: \(row\) => row\[id\], render:/g) || []).length, 2);
  assert.match(page, /titleColumn\('applicationName', 'Aplicación'\)/);
  assert.match(page, /titleColumn\('name', 'Nombre'\)/);
  assert.match(page, /<strong className="table-object-title">\{row\[id\]\}<\/strong>/);
  assert.match(css, /\.data-table \.table-object-title \{[^}]*font-weight: 800/);
});

test('open delivery projects show their next action, actions and dated milestones in the calendar', () => {
  assert.ok(CALENDAR_EVENT_TYPES.some((type) => type.id === 'project' && type.label === 'Proyecto'));
  const events = buildCalendarEvents({
    deliveryProjects: [
      { id: 'p1', name: 'Proyecto Uno', status: 'En curso', nextActionDate: '2026-11-20' },
      { id: 'p2', name: 'Proyecto Cerrado', status: 'Cerrado', nextActionDate: '2026-11-20' },
      { id: 'p3', name: 'Proyecto Sin Fechas', status: 'Planificado', nextActionDate: '' },
    ],
    actions: [{ id: 'a1', entityType: 'delivery_project', entityId: 'p1', kind: 'action', status: 'pending', text: 'Llamar al cliente', dueDate: '2026-11-25' }],
    milestones: [
      { id: 'm1', projectId: 'p1', title: 'Go live', dueDate: '2026-12-01' },
      { id: 'm2', projectId: 'p3', title: 'Sin fecha', dueDate: 'no-date' },
    ],
  });
  assert.deepEqual(events.map((event) => [event.key, event.type, event.date, event.label]), [
    ['project:p1:action', 'project', '2026-11-20', 'Próxima acción: Proyecto Uno'],
    ['action:a1', 'action', '2026-11-25', 'Acción: Llamar al cliente — Proyecto Uno'],
    ['project:milestone:m1', 'project', '2026-12-01', 'Hito: Go live — Proyecto Uno'],
  ]);
  assert.deepEqual(events.map((event) => event.recordId), ['p1', 'p1', 'p1']);
});

function memoryStorage() {
  const data = new Map();
  return { getItem: (key) => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, String(value)) };
}

test('Proyectos and Informes remember their last tab and ignore unknown ones', () => {
  assert.deepEqual(PROJECT_TABS.map((tab) => [tab.id, tab.label]), [['deliveryProjects', 'Proyectos'], ['naqPortfolio', 'Asignar NAQ']]);
  assert.equal(DEFAULT_PROJECT_TAB, 'deliveryProjects');
  assert.deepEqual(REPORT_TABS.slice(0, 3).map((tab) => tab.label), ['Resumen actual', 'Evolución mensual', 'Informe mensual']);
  assert.ok(isProjectTab('deliveryProjects'));
  assert.ok(!isReportTab('nope'));
  const storage = memoryStorage();
  assert.equal(loadProjectTab(storage), DEFAULT_PROJECT_TAB);
  assert.equal(saveProjectTab('deliveryProjects', storage), true);
  assert.equal(loadProjectTab(storage), 'deliveryProjects');
  assert.equal(saveProjectTab('nope', storage), false);
  assert.equal(loadReportTab(storage), DEFAULT_REPORT_TAB);
  assert.equal(saveReportTab('people', storage), true);
  assert.equal(loadReportTab(storage), 'people');
  assert.equal(loadReportTab(null), DEFAULT_REPORT_TAB);
});
