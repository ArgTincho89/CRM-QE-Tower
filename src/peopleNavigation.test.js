import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { assignmentCalendarNavigation, findAssignmentNavigationTarget, trainingNavigationFilters } from './peopleNavigation.js';

describe('assignment calendar navigation', () => {
  test('carries the selected assignment id to the assignments tab', () => {
    assert.deepEqual(assignmentCalendarNavigation('AS-42'), { tab: 'assignments', assignmentTargetId: 'AS-42' });
  });

  test('resolves only the exact target, including completed or expired assignments', () => {
    const records = [
      { id: 'AS-1', completedDate: '' },
      { id: 'AS-2', completedDate: '2026-01-01', endDate: '2025-12-31' },
    ];
    assert.equal(findAssignmentNavigationTarget(records, 'AS-2'), records[1]);
    assert.equal(findAssignmentNavigationTarget(records, 'AS-missing'), null);
  });
});

describe('training navigation from Informes > Formación', () => {
  test('report ids filter each panel to its own records, the plan on every year', () => {
    assert.deepEqual(trainingNavigationFilters('talentCertifications', { certificationIds: ['TC1'], planIds: ['P1', 'P5'] }), {
      planFilter: { year: 'all', recordIds: ['P1', 'P5'] },
      certificationFilter: { recordIds: ['TC1'] },
    });
    assert.deepEqual(trainingNavigationFilters('trainingPlan', { certificationIds: [], planIds: ['P2'] }), {
      planFilter: { year: 'all', recordIds: ['P2'] },
      certificationFilter: {},
    }, 'a source without ids is cleared, not left with an older selection');
  });

  test('other filters only reach the opened sub-tab', () => {
    assert.deepEqual(trainingNavigationFilters('trainingPlan', { year: 'all', status: 'En curso' }), { planFilter: { year: 'all', status: 'En curso' }, certificationFilter: undefined });
    assert.deepEqual(trainingNavigationFilters('talentCertifications', { status: 'Obtenida' }), { planFilter: undefined, certificationFilter: { status: 'Obtenida' } });
    assert.deepEqual(trainingNavigationFilters('trainingCatalog', undefined), { planFilter: undefined, certificationFilter: undefined });
  });
});
