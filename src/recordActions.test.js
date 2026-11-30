import assert from 'node:assert/strict';
import test from 'node:test';
import { MILESTONE_ENTITY_PATHS, RECORD_ACTION_ENTITY_TYPES, deriveNextActionDate, deriveNextMilestone, earliestDatedMilestone, earliestPendingDueDate, isScheduledPendingAction, truncateActionText } from './recordActions.js';

const action = (dueDate, extra = {}) => ({ kind: 'action', status: 'pending', dueDate, ...extra });

test('notes and actions are available on every 2b owner, milestones only where they belong', () => {
  assert.deepEqual(RECORD_ACTION_ENTITY_TYPES['delivery-projects'], 'delivery_project');
  assert.deepEqual(RECORD_ACTION_ENTITY_TYPES['performance-reviews'], 'performance_review');
  assert.deepEqual(MILESTONE_ENTITY_PATHS, { opportunities: 'opportunity', 'delivery-projects': 'delivery_project' });
});

test('only pending actions with a valid due date are scheduled', () => {
  assert.equal(isScheduledPendingAction(action('2026-11-20')), true);
  assert.equal(isScheduledPendingAction(action('')), false);
  assert.equal(isScheduledPendingAction(action('2026-02-30')), false);
  assert.equal(isScheduledPendingAction(action('2026-11-20', { status: 'completed' })), false);
  assert.equal(isScheduledPendingAction(action('2026-11-20', { kind: 'note', status: 'note' })), false);
  assert.equal(isScheduledPendingAction(null), false);
});

test('the earliest pending due date wins, overdue dates included', () => {
  assert.equal(earliestPendingDueDate([action('2026-12-01'), action('2026-11-20'), action('')]), '2026-11-20');
  // An overdue pending action is the most urgent one, so it is chosen over future ones.
  assert.equal(earliestPendingDueDate([action('2026-12-01'), action('2025-01-10')]), '2025-01-10');
  assert.equal(earliestPendingDueDate([action('2025-01-10', { status: 'completed' }), action('2026-12-01')]), '2026-12-01');
  assert.equal(earliestPendingDueDate([]), '');
  assert.equal(earliestPendingDueDate(undefined), '');
});

test('the date is cleared when no pending dated action remains', () => {
  assert.equal(deriveNextActionDate([action('2026-11-20')], '2026-12-31'), '2026-11-20');
  assert.equal(deriveNextActionDate([action('')], '2026-12-31'), '');
  assert.equal(deriveNextActionDate([action('2026-11-20', { status: 'completed' })], '2026-12-31'), '');
  assert.equal(deriveNextActionDate([], ''), '');
  assert.equal(deriveNextActionDate([], null), '');
});

test('the earliest dated milestone wins, overdue dates included', () => {
  const milestones = [
    { title: 'Futura', dueDate: '2026-12-01' },
    { title: 'Vencida', dueDate: '2025-01-10' },
    { title: 'Sin fecha', dueDate: '' },
    { title: 'Fecha rota', dueDate: '2026-02-30' },
  ];
  assert.deepEqual(earliestDatedMilestone(milestones), { title: 'Vencida', dueDate: '2025-01-10' });
  assert.deepEqual(earliestDatedMilestone([]), { title: '', dueDate: '' });
  assert.deepEqual(earliestDatedMilestone(undefined), { title: '', dueDate: '' });
});

test('"Próximo hito" is derived from the earliest dated milestone', () => {
  assert.deepEqual(deriveNextMilestone([
    { title: 'Aprobación', dueDate: '2026-12-01' },
    { title: 'Entrega', dueDate: '2026-11-20' },
  ]), { title: 'Entrega', date: '2026-11-20' });
  assert.deepEqual(deriveNextMilestone([{ title: 'Sin fecha', dueDate: '' }]), { title: '', date: '' });
  assert.deepEqual(deriveNextMilestone(undefined), { title: '', date: '' });
});

test('action text is collapsed and truncated with an ellipsis', () => {
  assert.equal(truncateActionText('  Llamar   al cliente '), 'Llamar al cliente');
  assert.equal(truncateActionText('abcdefghij', 5), 'abcd…');
  assert.equal(truncateActionText('abcde', 5), 'abcde');
  assert.equal(truncateActionText(undefined), '');
});
