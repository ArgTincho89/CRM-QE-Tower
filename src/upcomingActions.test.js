import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { daysBetween } from './calendar.js';
import {
  actionCountLabel, buildUpcomingActions, classifyActionDay, formatActionDate, isUpcomingActionEvent, relativeActionLabel,
  UPCOMING_ACTIONS_HORIZON_DAYS,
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
    assert.equal(actionCountLabel(1), '1 vencimiento');
    assert.equal(actionCountLabel(0), '0 vencimientos');
    assert.equal(actionCountLabel(3), '3 vencimientos');
  });

  test('the default horizon is 10 calendar days and has no row cap', () => {
    assert.equal(UPCOMING_ACTIONS_HORIZON_DAYS, 10);
  });
});

describe('isUpcomingActionEvent', () => {
  test('keeps pending dates, milestones, agreement end dates, assignment and certification dates', () => {
    assert.equal(isUpcomingActionEvent({ key: 'initiative:I1', type: 'initiative', recordId: 'I1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'project:P1:action', type: 'project', recordId: 'P1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'action:A1', type: 'action', entityType: 'agreement', recordId: 'AM1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'agreement:end:AM1', type: 'agreement', recordId: 'AM1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'opportunity:milestone:O1', type: 'opportunity', recordId: 'O1', isMilestone: true }), true);
    assert.equal(isUpcomingActionEvent({ key: 'project:milestone:M1', type: 'project', recordId: 'P1', isMilestone: true }), true);
    assert.equal(isUpcomingActionEvent({ key: 'assignment:X', type: 'assignment', recordId: 'X' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'certification:C', type: 'certification', recordId: 'C' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'training-plan:T1:plannedEndDate', type: 'training_plan', recordId: 'T1' }), true);
    assert.equal(isUpcomingActionEvent({ key: 'action:A2', type: 'action', entityType: 'performance_review', recordId: 'R1' }), false);
    assert.equal(isUpcomingActionEvent({ key: 'action:A3', type: 'action', entityType: 'initiative', recordId: 'I1', completed: true }), false);
  });
});

describe('buildUpcomingActions', () => {
  const clients = [{ id: 'C1', name: 'Acme' }];
  const people = [{ id: 'PE1', name: 'Laura Gil' }];

  test('shows all event kinds due today through the inclusive horizon with context per record', () => {
    const { items, total } = buildUpcomingActions({
      initiatives: [{ id: 'I1', title: 'Automatizar', stage: 'analysis', clientId: 'C1', ownerId: 'PE1', nextAction: 'Llamar al cliente', nextActionDate: '2026-12-10' }],
      opportunities: [{ id: 'O1', title: 'Migración', stage: 'qualification', account: 'Beta', owner: 'Ana Ruiz', nextActionDate: '2026-12-04' }],
      agreements: [{ id: 'AM1', title: 'Marco 2026', status: 'active', clientId: 'C1', ownerId: 'PE1', nextActionDate: '2026-12-01', endDate: '2026-12-05' }],
      deliveryProjects: [{ id: 'P1', name: 'Portal', status: 'En curso', clientName: 'Gamma', talentName: 'Pedro', nextActionDate: '2026-12-05' }],
      clients, people,
    }, TODAY);
    assert.equal(total, 4);
    assert.deepEqual(items.map((item) => [item.recordType, item.date, item.status, item.relativeLabel]), [
      ['opportunity', '2026-12-04', 'today', 'Hoy'],
      ['agreement', '2026-12-05', 'upcoming', 'Mañana'],
      ['delivery_project', '2026-12-05', 'upcoming', 'Mañana'],
      ['initiative', '2026-12-10', 'upcoming', 'En 6 días'],
    ]);
    const [opportunity, agreement, project, initiative] = items;
    assert.deepEqual([agreement.recordTypeLabel, agreement.recordName, agreement.client, agreement.responsible], ['Acuerdo Marco', 'Marco 2026', 'Acme', 'Laura Gil']);
    assert.deepEqual([opportunity.recordTypeLabel, opportunity.client, opportunity.responsible], ['Oportunidad', 'Beta', 'Ana Ruiz']);
    assert.deepEqual([project.recordTypeLabel, project.recordName, project.client, project.responsible], ['Proyecto', 'Portal', 'Gamma', 'Pedro']);
    assert.deepEqual([initiative.recordTypeLabel, initiative.actionText, initiative.client], ['Iniciativa', 'Llamar al cliente', 'Acme']);
    assert.deepEqual(items.map((item) => [item.countdown.tone, item.countdown.label]), [
      ['warning', 'Vence hoy'], ['warning', 'Vence en 1 día'], ['warning', 'Vence en 1 día'], ['warning', 'Vence en 6 días'],
    ]);
    assert.equal(agreement.key, 'agreement:end:AM1');
  });

  test('shows persisted next-action text or the calendar event label for record dates', () => {
    const { items } = buildUpcomingActions({
      initiatives: [{ id: 'I1', title: 'Automatizar', stage: 'analysis', nextAction: 'Llamar al cliente', nextActionDate: '2026-12-05' }],
      opportunities: [{ id: 'O1', title: 'Migración', stage: 'qualification', nextActionDate: '2026-12-06' }],
      agreements: [{ id: 'A1', title: 'Marco 2026', status: 'active', nextActionDate: '2026-12-07' }],
    }, TODAY);

    assert.deepEqual(items.map(({ recordType, key, actionText }) => [recordType, key, actionText]), [
      ['initiative', 'initiative:I1', 'Llamar al cliente'],
      ['opportunity', 'opportunity:O1', 'O1 · Migración'],
      ['agreement', 'agreement:A1', 'A1 · Marco 2026'],
    ]);
  });

  test('excludes past-due rows and includes the tenth day, but not the eleventh', () => {
    const { items, total } = buildUpcomingActions({
      opportunities: [
        { id: 'O1', title: 'Antigua', stage: 'qualification', nextActionDate: '2025-01-15' },
        { id: 'O2', title: 'Límite', stage: 'qualification', nextActionDate: '2026-12-14' },
        { id: 'O3', title: 'Fuera', stage: 'qualification', nextActionDate: '2026-12-15' },
      ],
    }, TODAY);
    assert.equal(total, 1);
    assert.deepEqual(items.map((item) => item.recordId), ['O2']);
    assert.equal(items[0].relativeLabel, 'En 10 días');
  });

  test('renders every due item without an arbitrary row limit', () => {
    const opportunities = Array.from({ length: 13 }, (_, index) => ({ id: `O${String(index).padStart(2, '0')}`, title: `Op ${index}`, stage: 'qualification', nextActionDate: '2026-12-06' }));
    const { items, total } = buildUpcomingActions({ opportunities }, TODAY);
    assert.equal(total, 13);
    assert.equal(items.length, 13);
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

  test('includes milestones, agreement/project ends, assignments, renewals and active training-plan dates', () => {
    const { items } = buildUpcomingActions({
      opportunities: [{ id: 'O1', title: 'Oportunidad', stage: 'proposal', nextActionDate: '2026-12-05', nextMilestone: 'Revisión', nextMilestoneDate: '2026-12-06' }],
      agreements: [{ id: 'G1', title: 'Acuerdo', status: 'active', endDate: '2026-12-09' }],
      deliveryProjects: [{ id: 'P1', name: 'Proyecto', status: 'En curso', endDate: '2026-12-14' }],
      assignments: [
        { id: 'A1', talentName: 'Talento', endDate: '2026-12-10' },
        { id: 'A2', talentName: 'Completada', endDate: '2026-12-11', completedDate: '2026-12-01' },
        { id: 'A3', talentName: 'Fecha inválida', endDate: '2026-02-30' },
      ],
      actions: [{ id: 'ACT1', kind: 'action', status: 'pending', text: 'Llamar', dueDate: '2026-12-05', entityType: 'opportunity', entityId: 'O1' }],
      milestones: [
        { id: 'M1', opportunityId: 'O1', title: 'Revisión', dueDate: '2026-12-06' },
        { id: 'M2', projectId: 'P1', title: 'Entrega', dueDate: '2026-12-08' },
      ],
      certifications: [
        { id: 'C1', courseName: 'Certificación', talentName: 'Talento', renewalDate: '2026-12-11' },
        { id: 'C2', courseName: 'Completada', renewalDate: '2026-12-12', completedDate: '2026-12-01' },
      ],
      trainingPlans: [
        { id: 'T1', courseName: 'Formación activa', status: 'En curso', plannedEndDate: '2026-12-14', expiryDate: '2026-12-15' },
        { id: 'T2', courseName: 'Formación completada', status: 'Completada', plannedEndDate: '2026-12-07' },
      ],
    }, TODAY);
    assert.deepEqual(items.map((item) => item.key), [
      'action:ACT1', 'milestone:M1', 'project:milestone:M2', 'agreement:end:G1', 'assignment:A1', 'certification:C1', 'project:P1:end', 'training-plan:T1:plannedEndDate',
    ]);
  });

  test('completed milestones never appear as pending due items', () => {
    const { items } = buildUpcomingActions({
      opportunities: [{ id: 'O1', title: 'Oportunidad', stage: 'proposal' }],
      milestones: [
        { id: 'M1', opportunityId: 'O1', title: 'Pendiente', dueDate: '2026-12-05', completed: false },
        { id: 'M2', opportunityId: 'O1', title: 'Completado', dueDate: '2026-12-06', completed: true },
      ],
    }, TODAY);
    assert.deepEqual(items.map((item) => item.key), ['milestone:M1']);
  });

  test('excludes archived, completed, closed and inactive records', () => {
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
    assert.equal(total, 1);
    assert.deepEqual(items.map((item) => item.key), ['opportunity:milestone:O2']);
  });
});

describe('Inicio structure', () => {
  const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

  test('the home page renders upcoming due items and Alerts beside the KPI cards', () => {
    const app = read('./App.jsx');
    const home = app.match(/if \(page === 'home'\) return (.*);\r?\n/);
    assert.ok(home, 'the home branch is a single return');
    assert.ok(home[1].indexOf('<PipelineKpiCards') < home[1].indexOf('<UpcomingActionsPanel'), 'the list follows the KPI cards');
    assert.match(app, /onOpenEvent=\{openCalendarEvent\}[^\n]*onLogout=\{handleLogout\}/, 'rows open records like the Calendario');
    assert.match(app, /<h3 id="upcoming-actions-title">Próximos vencimientos<\/h3>/);
    assert.match(app, /<h3 id="home-alerts-title">Alertas<\/h3>/);
    assert.match(app, /onNavigate\('calendar'\)\}>Ver calendario</);
    assert.match(app, /No hay vencimientos en los próximos \{UPCOMING_ACTIONS_HORIZON_DAYS\} días\./);
    assert.match(app, /<button type="button" className="upcoming-action-row"/);
    assert.match(app, /className=\{`status-pill \$\{item\.recordTypeTone\}`\}>\{item\.recordTypeLabel\}/);
    assert.match(app, /className=\{`expiry-chip expiry-chip-\$\{item\.countdown\.tone\}`\}>\{item\.countdown\.label\}/);
  });

  test('styles place due items beside alerts and stack on narrow screens', () => {
    const css = read('./styles.css');
    assert.match(css, /\.home-due-grid\s*\{[^}]*grid-template-columns: minmax\(0, 2fr\) minmax\(260px, 1fr\)/);
    assert.match(css, /@media \(max-width: 620px\) \{\s*\.upcoming-action-row \{[^}]*grid-template-columns: minmax\(0, 1fr\) 18px/);
  });
});
