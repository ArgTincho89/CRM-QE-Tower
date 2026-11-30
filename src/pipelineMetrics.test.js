import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ALL_YEARS, availableYears, computePipelineKpis, countActiveProjects, countReferencedClients, filterByYear, normalizeYearSelection, opportunityTypeBreakdown, recordYear } from './pipelineMetrics.js';

const opportunities = [
  { id: 'OP-1', createdAt: '2025-03-01T10:00:00.000Z', amount: '1.000 €', qaPercent: 50, probability: 80, opportunityType: 'tender', clientId: 'c1' },
  { id: 'OP-2', createdAt: '2026-01-15T10:00:00.000Z', amount: '2.000 €', qaPercent: 25, probability: null, opportunityType: 'offer', clientId: 'c2' },
  { id: 'OP-3', createdAt: '2026-06-01T10:00:00.000Z', amount: '4.000 €', qaPercent: 100, probability: 50, opportunityType: '', clientId: 'c1' },
  { id: 'OP-4', createdAt: '2026-07-01T10:00:00.000Z', amount: '9.000 €', qaPercent: 100, probability: 100, opportunityType: 'staffing', archivedAt: '2026-08-01T00:00:00.000Z' },
];
const initiatives = [
  { id: 'IN-1', createdAt: '2026-02-01T00:00:00.000Z', stage: 'pending', clientId: 'c3' },
  { id: 'IN-2', createdAt: '2026-02-01T00:00:00.000Z', stage: 'completed', clientId: 'c1' },
  { id: 'IN-3', createdAt: '2026-02-01T00:00:00.000Z', stage: 'in_progress', archivedAt: '2026-03-01', clientName: 'Beta' },
  { id: 'IN-4', createdAt: '2024-02-01T00:00:00.000Z', stage: 'following', clientId: 'c4' },
];
const agreements = [
  { id: 'AG-1', createdAt: '2026-05-01T00:00:00.000Z', status: 'active', clientId: 'c2' },
  { id: 'AG-2', createdAt: '2025-05-01T00:00:00.000Z', status: 'active', clientId: 'c5' },
  { id: 'AG-3', createdAt: '2026-05-01T00:00:00.000Z', status: 'inactive' },
];
const clients = [
  { id: 'CL-1', createdAt: '2026-01-01T00:00:00.000Z', active: true },
  { id: 'CL-2', createdAt: '2025-01-01T00:00:00.000Z', active: true },
  { id: 'CL-3', createdAt: '2026-01-01T00:00:00.000Z', active: false },
];

describe('year helpers', () => {
  test('recordYear reads createdAt or created_at and ignores missing or invalid dates', () => {
    assert.equal(recordYear({ createdAt: '2026-12-31T23:59:59.000Z' }), 2026);
    assert.equal(recordYear({ created_at: '2024-01-01 08:00:00' }), 2024);
    assert.equal(recordYear({}), null);
    assert.equal(recordYear({ createdAt: 'yesterday' }), null);
    assert.equal(recordYear(null), null);
  });

  test('normalizeYearSelection accepts years and "all", rejects anything else', () => {
    assert.equal(normalizeYearSelection('2026'), 2026);
    assert.equal(normalizeYearSelection(2025), 2025);
    assert.equal(normalizeYearSelection(ALL_YEARS), ALL_YEARS);
    assert.equal(normalizeYearSelection('abc'), null);
    assert.equal(normalizeYearSelection(null), null);
  });

  test('filterByYear keeps records created in the year; "all" keeps everything', () => {
    const list = [...opportunities, { id: 'OP-X' }];
    assert.deepEqual(filterByYear(list, 2026).map((item) => item.id), ['OP-2', 'OP-3', 'OP-4']);
    assert.equal(filterByYear(list, ALL_YEARS).length, 5);
    assert.deepEqual(filterByYear(undefined, 2026), []);
  });

  test('availableYears lists data years, the current year and the selected year, newest first', () => {
    assert.deepEqual(availableYears([opportunities, initiatives], 2027), [2027, 2026, 2025, 2024]);
    assert.deepEqual(availableYears([[]], 2026, 2019), [2026, 2019]);
    assert.deepEqual(availableYears([opportunities], 2026, ALL_YEARS), [2026, 2025]);
  });
});

describe('CRM QE KPIs per year', () => {
  test('every card metric uses only records created in the selected year', () => {
    const kpis = computePipelineKpis({ opportunities, initiatives, agreements, clients }, 2026);
    assert.equal(kpis.activeClients, 4);
    assert.equal(kpis.activeInitiatives, 1);
    assert.equal(kpis.activeOpportunities, 2);
    assert.equal(kpis.activeAgreements, 1);
    assert.equal(kpis.pipelineQe, 2000 * 0.25 + 4000);
    assert.equal(kpis.weightedPipeline, 2000);
  });

  test('"all" covers every year but still ignores archived opportunities and inactive records', () => {
    const kpis = computePipelineKpis({ opportunities, initiatives, agreements, clients }, ALL_YEARS);
    assert.equal(kpis.activeClients, 6);
    assert.equal(kpis.activeInitiatives, 2);
    assert.equal(kpis.activeOpportunities, 3);
    assert.equal(kpis.activeAgreements, 2);
    assert.equal(kpis.pipelineQe, 500 + 500 + 4000);
    assert.equal(kpis.weightedPipeline, 400 + 2000);
  });

  test('a year without weighted opportunities reports null', () => {
    const kpis = computePipelineKpis({ opportunities }, 2024);
    assert.equal(kpis.activeOpportunities, 0);
    assert.equal(kpis.pipelineQe, 0);
    assert.equal(kpis.weightedPipeline, null);
  });

  test('the opportunity type breakdown follows the year filter', () => {
    const kpis = computePipelineKpis({ opportunities }, 2026);
    assert.deepEqual(kpis.opportunityTypes.map(({ label, count }) => [label, count]), [['Pliego', 0], ['Oferta', 1], ['Dotación de personal', 0], ['Sin tipo', 1]]);
  });

  test('opportunities in Resultado are not active and stay out of the card and its breakdown', () => {
    const closed = { id: 'OP-5', createdAt: '2026-09-01T10:00:00.000Z', amount: '8.000 €', qaPercent: 100, probability: 100, opportunityType: 'tender', stage: 'result' };
    const kpis = computePipelineKpis({ opportunities: [...opportunities, closed] }, 2026);
    assert.equal(kpis.activeOpportunities, 2);
    assert.deepEqual(kpis.opportunityTypes.map(({ label, count }) => [label, count]), [['Pliego', 0], ['Oferta', 1], ['Dotación de personal', 0], ['Sin tipo', 1]]);
  });

  test('lost and discarded opportunities leave every open KPI and add to the won KPI only when won', () => {
    const closed = [
      { id: 'OP-5', createdAt: '2026-09-01T10:00:00.000Z', amount: '8.000 €', qaPercent: 100, probability: 100, outcome: 'lost' },
      { id: 'OP-6', createdAt: '2026-09-01T10:00:00.000Z', amount: '7.000 €', qaPercent: 100, probability: 100, outcome: 'discarded' },
      { id: 'OP-7', createdAt: '2026-09-01T10:00:00.000Z', amount: '6.000 €', qaPercent: 100, probability: 100, outcome: 'won' },
    ];
    const kpis = computePipelineKpis({ opportunities: [...opportunities, ...closed] }, 2026);
    assert.equal(kpis.activeOpportunities, 2);
    assert.equal(kpis.pipelineQe, 2000 * 0.25 + 4000);
    assert.equal(kpis.weightedPipeline, 2000);
    assert.deepEqual(kpis.won, { amount: 6000, count: 1 });
  });

  test('pre-filtered collections drive every card, including proposals and won deals', () => {
    const collections = { opportunities, initiatives, agreements, clients, proposals: [{ id: 'P-1', type: 'Externa' }] };
    const all = computePipelineKpis(collections, 2026);
    const lob = computePipelineKpis({
      opportunities: opportunities.filter((item) => item.deliveryType === 'LOB'),
      initiatives: initiatives.filter((item) => item.deliveryType === 'LOB'),
      agreements: agreements.filter((item) => item.deliveryType === 'LOB'),
      clients: clients.filter((item) => item.deliveryType === 'LOB'),
      proposals: [],
    }, 2026);
    assert.equal(all.externalProposals, 1);
    assert.equal(lob.externalProposals, 0);
    for (const key of ['activeClients', 'activeInitiatives', 'activeOpportunities', 'activeAgreements', 'pipelineQe']) {
      assert.equal(lob[key], 0, `${key} must follow the delivery-type filter`);
    }
    assert.equal(lob.weightedPipeline, null, 'no filtered opportunity has a probability');
    assert.deepEqual(lob.won, { amount: 0, count: 0 });
  });

  test('opportunityTypeBreakdown counts unknown and missing types as "Sin tipo"', () => {
    const breakdown = opportunityTypeBreakdown([{ opportunityType: 'tender' }, { opportunityType: 'legacy' }, {}]);
    assert.deepEqual(breakdown.map(({ id, count }) => [id, count]), [['tender', 1], ['offer', 0], ['staffing', 0], ['none', 2]]);
    assert.equal(opportunityTypeBreakdown(undefined).reduce((sum, item) => sum + item.count, 0), 0);
  });
});

describe('Proyectos KPI', () => {
  const projects = [
    { id: 'PJ-1', createdAt: '2026-01-10T00:00:00.000Z', status: 'En curso' },
    { id: 'PJ-2', createdAt: '2026-02-10T00:00:00.000Z', status: 'Cerrado' },
    { id: 'PJ-3', createdAt: '2025-03-10T00:00:00.000Z', status: 'Planificado' },
    { id: 'PJ-4', createdAt: '2026-04-10T00:00:00.000Z', status: '' },
  ];

  test('counts non-closed delivery projects created in the selected year', () => {
    assert.equal(countActiveProjects(projects, 2026), 2);
    assert.equal(countActiveProjects(projects, 2025), 1);
    assert.equal(countActiveProjects(projects, 2024), 0);
    assert.equal(countActiveProjects(projects, ALL_YEARS), 3);
    assert.equal(countActiveProjects(undefined, 2026), 0);
  });

  test('the KPI exposes the count and follows pre-filtered collections', () => {
    assert.equal(computePipelineKpis({ projects }, 2026).projects, 2);
    assert.equal(computePipelineKpis({ projects }, ALL_YEARS).projects, 3);
    assert.equal(computePipelineKpis({ projects: projects.filter((item) => item.deliveryType === 'LOB') }, 2026).projects, 0);
  });
});

describe('Clientes KPI', () => {
  test('counts distinct referenced clients across all three collections, not master records', () => {
    const count = countReferencedClients({ opportunities, initiatives, agreements }, 2026);
    // c1 (opportunity + initiative), c2 (opportunity + agreement), c3 (initiative) and Beta (legacy name).
    assert.equal(count, 4);
    // The master list is deliberately not a source: these clients never appear in a record.
    assert.equal(countReferencedClients({ clients }, 2026), 0);
  });

  test('bridges IDs and normalized clientName/account aliases deterministically', () => {
    const records = [
      { clientId: 'c1', clientName: 'Acme' },
      { clientId: 'c1', account: 'Acme' },
      { clientName: '  acme  ', account: 'Acme' },
      { account: 'ACME' },
      { clientName: 'Globex' },
    ];
    // The ID-backed Acme and its legacy name-only rows resolve to one client; Globex is another.
    assert.equal(countReferencedClients({ opportunities: records }, ALL_YEARS), 2);
  });

  test('joins a name-only legacy reference to the same client ID across collections', () => {
    assert.equal(countReferencedClients({
      opportunities: [{ clientId: 'client-7', clientName: 'Ácme  Corp' }],
      initiatives: [{ account: 'ACME Corp' }],
      agreements: [{ clientId: 'client-8', clientName: 'Acme Corp' }],
    }, ALL_YEARS), 1);
  });

  test('ignores rows without a client, including the "Sin cliente" placeholder', () => {
    const records = [
      { account: '' },
      { clientName: '', account: 'Sin cliente' },
      { clientId: '', account: '—' },
    ];
    assert.equal(countReferencedClients({ opportunities: records, initiatives: records, agreements: records }, ALL_YEARS), 0);
  });

  test('follows the year filter of each collection', () => {
    assert.equal(countReferencedClients({ opportunities, initiatives, agreements }, 2024), 1);
    assert.equal(countReferencedClients({ opportunities, initiatives, agreements }, 2025), 2);
  });
});
