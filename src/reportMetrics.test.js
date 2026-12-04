import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isMonthlyReportEntryValid, monthFilterRange, normalizeMonthlyReport, reportOutcomeColumns, summarizeOpportunityOutcomes } from './reportMetrics.js';

describe('report metrics', () => {
  test('outcome columns use plural Spanish labels', () => {
    assert.deepEqual(reportOutcomeColumns, [['won', 'Ganadas'], ['lost', 'Perdidas'], ['discarded', 'Descartadas']]);
  });

  test('counts open and closed opportunities, skipping archived ones', () => {
    const summary = summarizeOpportunityOutcomes([
      { outcome: '' }, { outcome: 'won' }, { outcome: 'won' }, { outcome: 'lost' },
      { outcome: 'won', archivedAt: '2026-01-01' }, { outcome: 'weird' }, null,
    ]);
    assert.deepEqual(summary, { open: 1, won: 2, lost: 1, discarded: 0 });
    assert.deepEqual(summarizeOpportunityOutcomes(undefined), { open: 0, won: 0, lost: 0, discarded: 0 });
  });

  test('month ranges cover the whole month, leap years included', () => {
    assert.deepEqual(monthFilterRange('2026-03'), { from: '2026-03-01', to: '2026-03-31' });
    assert.deepEqual(monthFilterRange('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
    assert.deepEqual(monthFilterRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
    assert.deepEqual(monthFilterRange('bad'), { from: '', to: '' });
  });

  test('monthly report entries are valid whenever they carry a report object', () => {
    const entry = { report: {
      initiatives: { worked: [], created: [], completed: [] },
      opportunities: { created: { items: [], byType: [] }, results: { won: { items: [] }, lost: { items: [] }, discarded: { items: [] } } },
      pipeline: { opportunityIds: [] }, agreements: { created: [], endingSoon: [] }, topClients: [],
    } };
    assert.equal(isMonthlyReportEntryValid(entry), true);
    assert.equal(isMonthlyReportEntryValid(null), false);
    assert.equal(isMonthlyReportEntryValid({ report: null }), false);
    assert.equal(isMonthlyReportEntryValid({ report: [] }), false);
    assert.equal(isMonthlyReportEntryValid({ report: 'x' }), false);
    // Partial reports are normalized and rendered instead of rejected.
    assert.equal(isMonthlyReportEntryValid({ report: { opportunities: { results: {} } } }), true);
    assert.equal(isMonthlyReportEntryValid({ report: { ...entry.report, topClients: {} } }), true);
  });

  test('a legacy snapshot without newer blocks normalizes to the full renderable shape', () => {
    // Shape of the snapshots stored before pipeline.opportunityIds existed, with resynced data:
    // null amounts and counts, null list entries, legacy stage names and missing blocks.
    const legacy = {
      period: '2025-06',
      initiatives: { worked: [null, { id: 'IN-1', title: null, stage: 'won' }], created: 'n/a' },
      opportunities: {
        created: { count: null, amount: null, items: [{ id: 'OP-1', title: 'A', client: null, amount: null, qeAmount: '12.5' }, null], byType: [{ label: null, count: null }] },
        results: { won: { count: 1, amount: '1000', items: [{ id: 'OP-2', amount: 1000 }] }, lost: null },
      },
      pipeline: { count: 3, qeAmount: null, weightedAmount: 'abc' },
      agreements: { created: [{ id: 'AM-1', endDate: null, amount: null }] },
    };
    const report = normalizeMonthlyReport(legacy);
    assert.equal(report.label, '2025-06');
    assert.deepEqual(report.initiatives.worked, [{ id: 'IN-1', title: '', stage: 'won', stageLabel: 'won' }]);
    assert.deepEqual(report.initiatives.created, []);
    assert.deepEqual(report.initiatives.completed, []);
    assert.equal(report.opportunities.created.count, 1);
    assert.equal(report.opportunities.created.amount, 0);
    assert.deepEqual(report.opportunities.created.items[0], { id: 'OP-1', title: 'A', client: 'Sin cliente', typeLabel: 'Sin tipo', amount: 0, qeAmount: 12.5, closeDate: '' });
    assert.deepEqual(report.opportunities.created.byType, [{ label: 'Sin tipo', count: 0, amount: 0, qeAmount: 0 }]);
    assert.equal(report.opportunities.results.won.amount, 1000);
    assert.deepEqual(report.opportunities.results.lost, { count: 0, amount: 0, qeAmount: 0, items: [] });
    assert.deepEqual(report.opportunities.results.discarded.items, []);
    assert.deepEqual(report.pipeline, { count: 3, opportunityIds: [], qeAmount: 0, weightedAmount: null });
    assert.deepEqual(report.agreements.created, [{ id: 'AM-1', title: '', client: '', endDate: '', amount: 0 }]);
    assert.deepEqual(report.agreements.endingSoon, []);
    assert.equal(report.agreements.horizonDays, 90);
    assert.deepEqual(report.topClients, []);
    assert.equal(normalizeMonthlyReport(undefined), null);
  });
});
