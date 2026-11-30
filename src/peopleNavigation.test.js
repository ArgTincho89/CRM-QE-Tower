import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { assignmentCalendarNavigation, findAssignmentNavigationTarget } from './peopleNavigation.js';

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
