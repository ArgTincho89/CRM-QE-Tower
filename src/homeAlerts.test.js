import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { deriveHomeAlerts } from './homeAlerts.js';

const TODAY = new Date(2026, 11, 4, 12);

describe('Home alerts', () => {
  test('uses current and future peak assignment allocation and flags ended assignments without completion', () => {
    const alerts = deriveHomeAlerts({
      allowedModules: ['people'],
      assignments: [
        { id: 'a1', talentId: 't1', talentName: 'Ana', percentage: 60, startDate: '2026-11-01', endDate: '2026-12-10' },
        { id: 'a2', talentId: 't1', talentName: 'Ana', percentage: 50, startDate: '2026-12-10', endDate: '2027-01-10' },
        { id: 'a3', talentId: 't2', talentName: 'Bruno', percentage: 120, startDate: '2026-01-01', endDate: '2026-11-30' },
        { id: 'a4', talentId: 't3', talentName: 'Carla', percentage: 125, startDate: '2026-11-01', endDate: '2026-12-10', completedDate: '2026-12-01' },
        { id: 'a5', talentId: 't4', talentName: 'Diego', percentage: 30, endDate: '2026-11-30' },
      ],
    }, TODAY);
    assert.deepEqual(alerts.map(({ kind, id }) => [kind, id]), [
      ['allocation', 'allocation:t1'], ['assignment-ended', 'assignment-ended:a3'], ['assignment-ended', 'assignment-ended:a5'],
    ]);
    assert.match(alerts[0].description, /110 %/);
    assert.equal(alerts[0].event.recordId, 'a1');
  });

  test('shows only overdue pending actions and active expired agreements in authorized modules', () => {
    const alerts = deriveHomeAlerts({
      allowedModules: ['opportunities', 'agreements'],
      opportunities: [
        { id: 'o1', title: 'Abierta', stage: 'proposal', nextActionDate: '2026-12-02' },
        { id: 'o2', title: 'Cerrada', stage: 'result', outcome: 'won', nextActionDate: '2026-12-01' },
        { id: 'o3', title: 'Acción de ficha', stage: 'proposal', nextActionDate: '2026-12-01' },
      ],
      agreements: [
        { id: 'g1', title: 'Vencido', status: 'active', endDate: '2026-12-03' },
        { id: 'g2', title: 'Hoy', status: 'active', endDate: '2026-12-04' },
        { id: 'g3', title: 'Inactivo', status: 'inactive', endDate: '2026-11-01' },
      ],
      actions: [
        { id: 'x1', kind: 'action', status: 'pending', text: 'Llamar', dueDate: '2026-12-02', entityType: 'opportunity', entityId: 'o1' },
        { id: 'x2', kind: 'action', status: 'completed', text: 'Hecha', dueDate: '2026-12-01', entityType: 'opportunity', entityId: 'o1' },
        { id: 'x3', kind: 'action', status: 'pending', text: 'Cerrada', dueDate: '2026-12-01', entityType: 'opportunity', entityId: 'o2' },
        { id: 'x4', kind: 'action', status: 'pending', text: 'No autorizada', dueDate: '2026-12-01', entityType: 'initiative', entityId: 'i1' },
        { id: 'x5', kind: 'note', status: 'pending', text: 'Nota', dueDate: '2026-12-01', entityType: 'opportunity', entityId: 'o1' },
        { id: 'x6', kind: 'action', status: 'pending', text: 'Fecha inválida', dueDate: '2026-02-30', entityType: 'opportunity', entityId: 'o1' },
      ],
      assignments: [{ id: 'hidden', talentId: 't1', talentName: 'No visible', percentage: 200 }],
    }, TODAY);
    assert.deepEqual(alerts.map(({ kind, id }) => [kind, id]), [
      ['overdue-action', 'overdue-action:x1'], ['overdue-action', 'overdue-next-action:opportunity:o3'], ['expired-agreement', 'expired-agreement:g1'],
    ]);
  });

  test('does not derive any module anomaly from data the active profile cannot view', () => {
    const alerts = deriveHomeAlerts({
      allowedModules: ['initiatives'],
      assignments: [{ id: 'a1', talentId: 't1', talentName: 'Hidden', percentage: 200 }],
      agreements: [{ id: 'g1', status: 'active', endDate: '2026-12-01' }],
      actions: [{ id: 'x1', kind: 'action', status: 'pending', dueDate: '2026-12-01', entityType: 'opportunity', entityId: 'o1' }],
    }, TODAY);
    assert.deepEqual(alerts, []);
  });

  test('alerts only for overdue pending milestones, not completed milestones', () => {
    const alerts = deriveHomeAlerts({
      allowedModules: ['opportunities'],
      opportunities: [{ id: 'o1', title: 'Abierta', stage: 'proposal' }],
      milestones: [
        { id: 'm1', opportunityId: 'o1', title: 'Pendiente', dueDate: '2026-12-01', completed: false },
        { id: 'm2', opportunityId: 'o1', title: 'Completado', dueDate: '2026-12-02', completed: true },
      ],
    }, TODAY);
    assert.deepEqual(alerts.map((alert) => alert.id), ['overdue-milestone:m1']);
    assert.equal(alerts[0].event.milestoneId, 'm1');
  });
});
