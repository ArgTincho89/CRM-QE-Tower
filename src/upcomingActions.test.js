import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { daysBetween } from './calendar.js';
import {
  actionCountLabel, buildUpcomingActions, classifyActionDay, formatActionDate, isUpcomingActionEvent, relativeActionLabel,
  UPCOMING_ACTIONS_HORIZON_DAYS, UPCOMING_ACTIONS_LIMIT,
} from './upcomingActions.js';

// Local noon keeps the wall-clock date stable in any time zone.
const TODAY = new Date(2026, 11, 4, 12);

describe('upcoming action labels', () => {
  test('counts whole days between ISO dates', () => {
    assert.equal(daysBetween('2026-12-04', '2026-12-04'), 0);
    assert.equal(daysBetween('2026-12-04', '2027-01-01'), 28);
    assert.equal(daysBetween('2026-12-04', '2026-12-01'), -3);
  });

  test('classifies overdue, today and upcoming days', () => {
    assert.equal(classifyActionDay(-1), 'overdue');
    assert.equal(classifyActionDay(0), 'today');
    assert.equal(classifyActionDay(1), 'upcoming');
  });

  test('relative labels in Spanish', () => {
    assert.equal(relativeActionLabel(-1), 'Vencida · hace 1 día');
    assert.equal(relativeActionLabel(-5), 'Vencida · hace 5 días');
    assert.equal(relativeActionLabel(0), 'Hoy');
    assert.equal(relativeActionLabel(1), 'Mañana');
    assert.equal(relativeActionLabel(9), 'En 9 días');
  });

  test('formats dates and counters', () => {
    assert.equal(formatActionDate('2026-12-04'), '4/12/2026');
    assert.equal(formatActionDate('nope'), '');
    assert.equal(actionCountLabel(1), '1 acción');
    assert.equal(actionCountLabel(0), '0 acciones');
    assert.equal(actionCountLabel(3), '3 acciones');
  });

  test('default horizon and limit', () => {
    assert.equal(UPCOMING_ACTIONS_HORIZON_DAYS, 14);
    assert.equal(UPCOMING_ACTIONS_LIMIT, 10);
  });
});

describe('isUpcomingActionEvent', () => {
  test('keeps next action dates and dated actions only', () => {
    assert.equal(isUpcomingActionEvent({ key: 'initiative:I1', type: 'initiative', recordId: 'I1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'project:P1:action', type: 'project', recordId: 'P1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'action:A1', type: 'action', entityType: 'agreement', recordId: 'AM1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'agreement:end:AM1', type: 'agreement', recordId: 'AM1' }), false);
    assert.equal(isUpcomingActionEvent({ key: 'opportunity:milestone:O1', type: 'opportunity', recordId: 'O1', isMilestone: true }), false);
    assert.equal(isUpcomingActionEvent({ key: 'project:milestone:M1', type: 'project', recordId: 'P1', isMilestone: true }), false);
    assert.equal(isUpcomingActionEvent({ key: 'assignment:X', type: 'assignment', recordId: 'X' }), false);
    assert.equal(isUpcomingActionEvent({ key: 'certification:C', type: 'certification', recordId: 'C' }), false);
    assert.equal(isUpcomingActionEvent({ key: 'action:A2', type: 'action', entityType: 'performance_review', recordId: 'R1' }), false);
    assert.equal(isUpcomingActionEvent({ key: 'action:A3', type: 'action', entityType: 'initiative', recordId: 'I1', completed: true }), false);
  });
});

describe('buildUpcomingActions', () => {
  const clients = [{ id: 'C1', name: 'Acme' }];
  const people = [{ id: 'PE1', name: 'Laura Gil' }];

  test('orders overdue first, then today, then upcoming by date, with context per record', () => {
    const { items, total } = buildUpcomingActions({
      initiatives: [{ id: 'I1', title: 'Automatizar', stage: 'analysis', clientId: 'C1', ownerId: 'PE1', nextAction: 'Llamar al cliente', nextActionDate: '2026-12-10' }],
      opportunities: [{ id: 'O1', title: 'Migración', stage: 'qualification', account: 'Beta', owner: 'Ana Ruiz', nextActionDate: '2026-12-04' }],
      agreements: [{ id: 'AM1', title: 'Marco 2026', status: 'active', clientId: 'C1', ownerId: 'PE1', nextActionDate: '2026-12-01', endDate: '2026-12-05' }],
      deliveryProjects: [{ id: 'P1', name: 'Portal', status: 'En curso', clientName: 'Gamma', talentName: 'Pedro', nextActionDate: '2026-12-05' }],
      clients, people,
    }, TODAY);
    assert.equal(total, 4);
    assert.deepEqual(items.map((item) => [item.recordType, item.date, item.status, item.relativeLabel]), [
      ['agreement', '2026-12-01', 'overdue', 'Vencida · hace 3 días'],
      ['opportunity', '2026-12-04', 'today', 'Hoy'],
      ['delivery_project', '2026-12-05', 'upcoming', 'Mañana'],
      ['initiative', '2026-12-10', 'upcoming', 'En 6 días'],
    ]);
    const [agreement, opportunity, project, initiative] = items;
    assert.deepEqual([agreement.recordTypeLabel, agreement.recordName, agreement.client, agreement.responsible], ['Acuerdo Marco', 'Marco 2026', 'Acme', 'Laura Gil']);
    assert.deepEqual([opportunity.recordTypeLabel, opportunity.client, opportunity.responsible], ['Oportunidad', 'Beta', 'Ana Ruiz']);
    assert.deepEqual([project.recordTypeLabel, project.recordName, project.client, project.responsible], ['Proyecto', 'Portal', 'Gamma', 'Pedro']);
    assert.deepEqual([initiative.recordTypeLabel, initiative.actionText, initiative.client], ['Iniciativa', 'Llamar al cliente', 'Acme']);
    assert.deepEqual(items.map((item) => [item.countdown.tone, item.countdown.label]), [
      ['danger', 'Vencida hace 3 días'], ['warning', 'Vence hoy'], ['warning', 'Vence en 1 día'], ['warning', 'Vence en 6 días'],
    ], 'Inicio shows the same next-action chip as the tables');
    // The agreement end date ("Fin de vigencia") is inside the horizon but is not an action.
    assert.ok(items.every((item) => !item.key.startsWith('agreement:end')));
  });

  test('keeps every overdue action and cuts upcoming ones at the horizon', () => {
    const { items, total } = buildUpcomingActions({
      opportunities: [
        { id: 'O1', title: 'Antigua', stage: 'qualification', nextActionDate: '2025-01-15' },
        { id: 'O2', title: 'Límite', stage: 'qualification', nextActionDate: '2026-12-18' },
        { id: 'O3', title: 'Fuera', stage: 'qualification', nextActionDate: '2026-12-19' },
      ],
    }, TODAY);
    assert.equal(total, 2);
    assert.deepEqual(items.map((item) => item.recordId), ['O1', 'O2']);
    assert.equal(items[1].relativeLabel, 'En 14 días');
    assert.deepEqual([items[1].countdown.tone, items[1].countdown.label], ['neutral', 'Vence en 14 días'], '10 days or more is gray');
  });

  test('limits the rows but counts every action in the horizon', () => {
    const opportunities = Array.from({ length: 13 }, (_, index) => ({ id: `O${String(index).padStart(2, '0')}`, title: `Op ${index}`, stage: 'qualification', nextActionDate: '2026-12-06' }));
    const { items, total } = buildUpcomingActions({ opportunities }, TODAY);
    assert.equal(total, 13);
    assert.equal(items.length, 10);
    assert.equal(buildUpcomingActions({ opportunities }, TODAY, { limit: 3 }).items.length, 3);
  });

  test('uses dated pending actions and drops the record date they replace', () => {
    const { items } = buildUpcomingActions({
      initiatives: [{ id: 'I1', title: 'Automatizar', stage: 'analysis', nextAction: 'Texto de la ficha', nextActionDate: '2026-12-08' }],
      actions: [
        { id: 'A1', kind: 'action', status: 'pending', text: 'Enviar propuesta', dueDate: '2026-12-08', entityType: 'initiative', entityId: 'I1' },
        { id: 'A2', kind: 'action', status: 'completed', text: 'Hecha', dueDate: '2026-12-07', entityType: 'initiative', entityId: 'I1' },
        { id: 'A3', kind: 'note', status: 'pending', text: 'Nota', dueDate: '2026-12-07', entityType: 'initiative', entityId: 'I1' },
      ],
    }, TODAY);
    assert.deepEqual(items.map((item) => [item.key, item.actionText]), [['action:A1', 'Enviar propuesta']]);
    assert.equal(items[0].event.type, 'action');
  });

  test('excludes archived, completed, closed and inactive records and milestones', () => {
    const { items, total } = buildUpcomingActions({
      initiatives: [
        { id: 'I1', title: 'Archivada', stage: 'analysis', archivedAt: '2026-01-01', nextActionDate: '2026-12-05' },
        { id: 'I2', title: 'Completada', stage: 'completed', nextActionDate: '2026-12-05' },
      ],
      opportunities: [
        { id: 'O1', title: 'Cerrada', stage: 'result', outcome: 'won', nextActionDate: '2026-12-05' },
        { id: 'O2', title: 'Con hito', stage: 'qualification', nextMilestone: 'Demo', nextMilestoneDate: '2026-12-06' },
      ],
      agreements: [{ id: 'AM1', title: 'Inactivo', status: 'inactive', nextActionDate: '2026-12-05' }],
      deliveryProjects: [{ id: 'P1', name: 'Cerrado', status: 'Cerrado', nextActionDate: '2026-12-05' }],
    }, TODAY);
    assert.equal(total, 0);
    assert.deepEqual(items, []);
  });
});

describe('Inicio structure', () => {
  const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

  test('the home page renders "Próximas acciones" below the KPI cards', () => {
    const app = read('./App.jsx');
    const home = app.match(/if \(page === 'home'\) return (.*);\r?\n/);
    assert.ok(home, 'the home branch is a single return');
    assert.ok(home[1].indexOf('<PipelineKpiCards') < home[1].indexOf('<UpcomingActionsPanel'), 'the list follows the KPI cards');
    assert.match(app, /onOpenEvent=\{openCalendarEvent\}[^\n]*onLogout=\{handleLogout\}/, 'rows open records like the Calendario');
    assert.match(app, /<h3 id="upcoming-actions-title">Próximas acciones<\/h3>/);
    assert.match(app, /onNavigate\('calendar'\)\}>Ver todas en Calendario</);
    assert.match(app, /No hay acciones pendientes en los próximos \{UPCOMING_ACTIONS_HORIZON_DAYS\} días\./);
    assert.match(app, /<button type="button" className=\{`upcoming-action-row/);
  });

  test('styles highlight overdue rows and stack on narrow screens', () => {
    const css = read('./styles.css');
    assert.match(css, /\.upcoming-action-row\.upcoming-action-overdue\s*\{[^}]*border-left-color:\s*#c43c3c/);
    assert.match(css, /@media \(max-width: 620px\) \{\s*\.upcoming-action-row \{[^}]*grid-template-columns: minmax\(0, 1fr\) 18px/);
  });
});
