import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kpiNavigationTarget, navigateFromKpi } from './kpiNavigation.js';

test('shared KPI cards navigate to their matching sections and filtered opportunity lists', () => {
  assert.deepEqual(kpiNavigationTarget('clients'), { page: 'clients' });
  assert.deepEqual(kpiNavigationTarget('initiatives'), { page: 'initiatives' });
  assert.deepEqual(kpiNavigationTarget('opportunities'), { page: 'pipeline', view: 'table' });
  assert.deepEqual(kpiNavigationTarget('pipeline'), { page: 'pipeline', filters: { outcome: 'open' } });
  assert.deepEqual(kpiNavigationTarget('won'), { page: 'pipeline', filters: { outcome: 'won' } });
  assert.deepEqual(kpiNavigationTarget('agreements'), { page: 'agreements' });
  assert.deepEqual(kpiNavigationTarget('projects'), { page: 'projects' });
});

test('KPI destination filters are fresh values for independent navigation calls', () => {
  const first = kpiNavigationTarget('won');
  first.filters.outcome = 'lost';
  assert.deepEqual(kpiNavigationTarget('won'), { page: 'pipeline', filters: { outcome: 'won' } });
});

test('KPI navigation forwards destination and options separately', () => {
  let actual;
  navigateFromKpi((...args) => { actual = args; }, 'pipeline');
  assert.deepEqual(actual, ['pipeline', { filters: { outcome: 'open' } }]);
});
