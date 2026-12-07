import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kpiNavigationTarget, navigateFromKpi, navigateFromOpportunityBreakdown, opportunityBreakdownNavigationFilters } from './kpiNavigation.js';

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

test('opportunity breakdown navigation preserves selected KPI year and delivery type', () => {
  assert.deepEqual(opportunityBreakdownNavigationFilters('tender', 2026, 'LOB'), {
    opportunityType: 'tender', deliveryType: 'LOB', outcome: 'open', createdFrom: '2026-01-01', createdTo: '2026-12-31',
  });
  assert.deepEqual(opportunityBreakdownNavigationFilters('none', 'all', 'Propio'), {
    opportunityType: 'none', deliveryType: 'Propio', outcome: 'open',
  });
  let actual;
  navigateFromOpportunityBreakdown((...args) => { actual = args; }, 'staffing', 2025, 'Otra LOB');
  assert.deepEqual(actual, ['pipeline', { filters: {
    opportunityType: 'staffing', deliveryType: 'Otra LOB', outcome: 'open', createdFrom: '2025-01-01', createdTo: '2025-12-31',
  } }]);
});
