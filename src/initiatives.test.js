import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { initiativeStages } from './data.js';
import { moveOpportunityToStage } from './kanban.js';
import {
  INITIATIVE_STATUS_FILTERS,
  addInitiative,
  buildOpportunityPrefill,
  daysUntilDate,
  describeInitiativeUrgency,
  filterInitiativeRecords,
  filterInitiativesByStatus,
  initiativeCategoryLabel,
  isCrossSellingInitiative,
  isInitiativeCompleted,
  initiativeCountLabel,
  initiativeStatusLabel,
  initiativeUrgency,
  isActiveInitiative,
  mapInitiativeStage,
  removeInitiative,
  scopeInitiativesToPage,
  summarizeInitiatives,
  toInitiativeRecord,
} from './initiatives.js';

test('the initiative board shows the four stages, Completada included', () => {
  assert.deepEqual(initiativeStages.map(({ label }) => label), ['Pendiente', 'En curso', 'En seguimiento', 'Completada']);
  assert.equal(initiativeStages.length, 4);
  assert.deepEqual(INITIATIVE_STATUS_FILTERS.map(({ id }) => id), ['all', 'active', 'paused', 'discarded']);
});

test('completed and archived initiatives never count as active', () => {
  const list = [
    { id: 'IN-0001', stage: 'pending' },
    { id: 'IN-0002', stage: 'completed' },
    { id: 'IN-0003', stage: 'won' },
    { id: 'IN-0004', stage: 'following', operationalStatus: 'paused' },
    { id: 'IN-0005', stage: 'completed', archivedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'IN-0006', stage: 'in_progress', archivedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'IN-0007', stage: 'prospecting', operationalStatus: 'discarded' },
  ];
  assert.equal(isInitiativeCompleted(list[1]), true);
  assert.equal(isInitiativeCompleted(list[2]), true, 'legacy won maps to completed');
  assert.equal(isInitiativeCompleted(list[0]), false);
  assert.equal(isInitiativeCompleted(undefined), false);
  assert.deepEqual(list.filter(isActiveInitiative).map((item) => item.id), ['IN-0001', 'IN-0004', 'IN-0007']);
  assert.equal(isActiveInitiative(undefined), false);
  assert.deepEqual(summarizeInitiatives(list), { active: 3, completed: 2 });
  assert.deepEqual(summarizeInitiatives([]), { active: 0, completed: 0 });
  assert.equal(initiativeCountLabel(list), '3 activas · 2 completadas');
  assert.equal(initiativeCountLabel([{ stage: 'pending' }, { stage: 'completed' }]), '1 activa · 1 completada');
});

test('legacy commercial stages map onto the four initiative stages', () => {
  assert.equal(mapInitiativeStage('prospecting'), 'pending');
  assert.equal(mapInitiativeStage('analysis'), 'in_progress');
  assert.equal(mapInitiativeStage('waiting'), 'following');
  assert.equal(mapInitiativeStage('proposal'), 'following');
  assert.equal(mapInitiativeStage('won'), 'completed');
  assert.equal(mapInitiativeStage('lost'), 'pending');
  assert.equal(mapInitiativeStage('in_progress'), 'in_progress');
  assert.equal(mapInitiativeStage(undefined), 'pending');
});

test('moving an initiative card changes only its stage', () => {
  const list = [{ id: 'IN-0001', stage: 'pending', operationalStatus: 'paused' }];
  const moved = moveOpportunityToStage(list, 'IN-0001', 'following');
  assert.equal(moved[0].stage, 'following');
  assert.equal(moved[0].operationalStatus, 'paused');
});

test('status filters narrow the same board without creating columns', () => {
  const list = [
    { id: 'IN-0001', operationalStatus: 'active' },
    { id: 'IN-0002', operationalStatus: 'paused' },
    { id: 'IN-0003', operationalStatus: 'discarded' },
    { id: 'IN-0004' },
  ];
  assert.equal(filterInitiativesByStatus(list, 'all').length, 4);
  assert.deepEqual(filterInitiativesByStatus(list, 'active').map((item) => item.id), ['IN-0001', 'IN-0004']);
  assert.deepEqual(filterInitiativesByStatus(list, 'paused').map((item) => item.id), ['IN-0002']);
  assert.deepEqual(filterInitiativesByStatus(list, 'discarded').map((item) => item.id), ['IN-0003']);
  assert.equal(initiativeStatusLabel('paused'), 'Pausada');
  assert.equal(initiativeStatusLabel(undefined), 'Activa');
});

test('cross-selling page scopes initiatives by category', () => {
  const list = [{ id: 'a', category: 'Cross-selling' }, { id: 'b', category: 'Otros' }, { id: 'c', category: 'cross_selling' }];
  assert.deepEqual(scopeInitiativesToPage(list, 'crossSelling').map((item) => item.id), ['a', 'c']);
  assert.equal(scopeInitiativesToPage(list, 'initiatives').length, 3);
});

test('create-opportunity prefill inherits client and active services, defaults origin, and links the initiative', () => {
  const clients = [{ id: 'c1', name: 'Acme' }];
  const services = [
    { id: 's1', name: 'Testing', active: true, year: 2026 },
    { id: 's2', name: 'Legacy', active: false, year: 2026 },
    { id: 's3', name: 'Other', active: true, year: 2026 },
  ];
  const prefill = buildOpportunityPrefill({ id: 'IN-0007', clientId: 'c1', serviceIds: ['s1', 's2'] }, clients, services, 2026);
  assert.equal(prefill.clientId, 'c1');
  assert.equal(prefill.account, 'Acme');
  assert.equal(prefill.initiativeId, 'IN-0007');
  assert.equal(prefill.origin, 'Iniciativa interna');
  assert.deepEqual(prefill.serviceIds, ['s1']);
  assert.deepEqual(prefill.services.map((item) => item.id), ['s1']);
  assert.equal(prefill.id, undefined);
  assert.equal(buildOpportunityPrefill({ id: 'IN-0010', assignedUserId: 'user-7' }).assignedUserId, 'user-7');
  assert.equal('opportunityType' in prefill, false, 'the user must choose the opportunity type');
});

test('prefill works without client and falls back to initiative services', () => {
  const prefill = buildOpportunityPrefill({ id: 'IN-0008', services: [{ id: 's3' }] }, [], [{ id: 's3', active: true, year: 2026 }], 2026);
  assert.equal(prefill.clientId, '');
  assert.equal(prefill.assignedUserId, '');
  assert.equal(prefill.account, '');
  assert.deepEqual(prefill.serviceIds, ['s3']);
});

test('prefill carries over only active services of the current fiscal year', () => {
  const services = [
    { id: 'old', name: 'QA Automation', active: true, year: 2025 },
    { id: 'now', name: 'QA Automation', active: true, year: 2026 },
    { id: 'off', name: 'API Testing', active: false, year: 2026 },
    { id: 'next', name: 'AI Testing', active: true, year: 2027 },
  ];
  const prefill = buildOpportunityPrefill({ id: 'IN-0009', serviceIds: ['old', 'now', 'off', 'next'] }, [], services, 2026);
  assert.deepEqual(prefill.serviceIds, ['now']);
  assert.deepEqual(buildOpportunityPrefill({ id: 'IN-0009', serviceIds: ['old'] }, [], services, 2026).serviceIds, []);
});

test('archive and restore move records between lists without duplicating them', () => {
  const active = [{ id: 'IN-0001' }, { id: 'IN-0002' }];
  const afterArchive = removeInitiative(active, 'IN-0001');
  assert.deepEqual(afterArchive.map((item) => item.id), ['IN-0002']);
  const archived = addInitiative([], { id: 'IN-0001' });
  assert.equal(archived.length, 1);
  const restored = addInitiative(afterArchive, { id: 'IN-0001', title: 'back' });
  assert.deepEqual(restored.map((item) => item.id), ['IN-0001', 'IN-0002']);
  assert.equal(addInitiative(restored, { id: 'IN-0001' }).length, 2);
  assert.equal(removeInitiative(active, 'IN-9999').length, 2);
});

test('cross-selling scope keeps the current and the legacy category only', () => {
  const list = [
    { id: 'IN-1', category: 'Cross-selling' },
    { id: 'IN-2', category: 'cross_selling' },
    { id: 'IN-3', category: 'Prospección externa' },
  ];
  assert.equal(isCrossSellingInitiative(list[0]), true);
  assert.equal(isCrossSellingInitiative(list[2]), false);
  assert.deepEqual(scopeInitiativesToPage(list, 'crossSelling').map((item) => item.id), ['IN-1', 'IN-2']);
  assert.equal(scopeInitiativesToPage(list, 'initiatives').length, 3);
});

test('initiative category labels resolve legacy ids and fall back to Otros', () => {
  assert.equal(initiativeCategoryLabel('cross_selling'), 'Cross-selling');
  assert.equal(initiativeCategoryLabel('Prospección externa'), 'Prospección externa');
  assert.equal(initiativeCategoryLabel(''), 'Otros');
});

test('one search, status filter and page scope serve every initiative view', () => {
  const list = [
    { id: 'IN-1', title: 'Auditoría QA', category: 'Cross-selling', clientName: 'Acme', operationalStatus: 'active', assignedUserName: 'Ana Ruiz' },
    { id: 'IN-2', title: 'Automatización', category: 'cross_selling', clientName: 'Globex', operationalStatus: 'paused' },
    { id: 'IN-3', title: 'Nuevo servicio', category: 'Otros', clientName: 'Acme', operationalStatus: 'active' },
  ];
  assert.deepEqual(filterInitiativeRecords(list, { query: 'acme' }).map((item) => item.id), ['IN-1', 'IN-3']);
  assert.deepEqual(filterInitiativeRecords(list, { query: 'ana ruiz' }).map((item) => item.id), ['IN-1']);
  assert.deepEqual(filterInitiativeRecords(list, { page: 'crossSelling' }).map((item) => item.id), ['IN-1', 'IN-2']);
  assert.deepEqual(filterInitiativeRecords(list, { page: 'crossSelling', statusFilter: 'paused' }).map((item) => item.id), ['IN-2']);
  assert.deepEqual(filterInitiativeRecords(undefined), []);
});

test('report filters match initiative lifecycle, stage, category, priority and exact records', () => {
  const list = [
    { id: 'IN-1', stage: 'pending', category: 'Cross-selling', priority: 'Alta', operationalStatus: 'active', createdAt: '2026-03-10' },
    { id: 'IN-2', stage: 'completed', category: '', priority: '', operationalStatus: 'paused', createdAt: '2026-03-20' },
  ];
  assert.deepEqual(filterInitiativeRecords(list, { lifecycle: 'active' }).map((item) => item.id), ['IN-1']);
  assert.deepEqual(filterInitiativeRecords(list, { lifecycle: 'completed' }).map((item) => item.id), ['IN-2']);
  assert.deepEqual(filterInitiativeRecords(list, { stage: 'pending', category: 'Cross-selling', priority: 'Alta' }).map((item) => item.id), ['IN-1']);
  assert.deepEqual(filterInitiativeRecords(list, { recordIds: ['IN-2'], createdFrom: '2026-03-15' }).map((item) => item.id), ['IN-2']);
});

test('initiative display records carry the list and table fields', () => {
  const source = {
    id: 'IN-000123',
    title: 'Auditoría',
    category: 'cross_selling',
    clientName: '',
    stage: 'won',
    operationalStatus: 'paused',
    priority: '',
    nextActionDate: '2026-12-01',
    services: [{ id: 'S1', name: 'Testing' }, { id: 'S2', name: 'Performance' }],
    links: [{ id: 'L1', title: 'Drive', url: 'https://example.com' }],
    opportunities: [{ id: 'OP-1' }, { id: 'OP-2' }],
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const record = toInitiativeRecord(source);
  assert.equal(record.account, 'Sin cliente');
  assert.equal(record.categoryLabel, 'Cross-selling');
  assert.equal(record.stage, 'completed');
  assert.equal(record.stageLabel, 'Completada');
  assert.equal(record.statusLabel, 'Pausada');
  assert.equal(record.priority, 'Media');
  assert.equal(record.initiativeDue, '2026-12-01');
  assert.equal(record.servicesLabel, 'Testing, Performance');
  assert.equal(record.linkCount, 1);
  assert.equal(record.generatedOpportunityCount, 2);
  assert.equal(record.entityType, 'initiative');
  assert.equal(record.cardKey, 'initiative:IN-000123');
  assert.equal(record.sourceRecord, source);
});

test('initiative display records tolerate missing relations', () => {
  const record = toInitiativeRecord({ id: 'IN-1', title: 'X', stage: 'pending', linkedOpportunityCount: 3 });
  assert.equal(record.servicesLabel, '');
  assert.equal(record.linkCount, 0);
  assert.equal(record.generatedOpportunityCount, 3);
});

describe('initiative next-action urgency', () => {
  // Late local evening: a UTC-based comparison would drift a day in some time zones.
  const today = new Date(2026, 10, 15, 23, 30);
  const withDays = (days, extra = {}) => {
    const date = new Date(2026, 10, 15 + days);
    const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return { id: 'IN-1', stage: 'pending', nextActionDate: iso, ...extra };
  };

  test('daysUntilDate counts local calendar days and rejects malformed dates', () => {
    assert.equal(daysUntilDate('2026-11-15', today), 0);
    assert.equal(daysUntilDate('2026-11-20', today), 5);
    assert.equal(daysUntilDate('2026-11-14', today), -1);
    assert.equal(daysUntilDate('2026-12-01', today), 16);
    assert.equal(daysUntilDate('', today), null);
    assert.equal(daysUntilDate('15/11/2026', today), null);
  });

  test('boundaries: 6 days none, 5 and 1 soon, 0 and -1 due', () => {
    assert.equal(initiativeUrgency(withDays(6), today), 'none');
    assert.equal(initiativeUrgency(withDays(5), today), 'soon');
    assert.equal(initiativeUrgency(withDays(1), today), 'soon');
    assert.equal(initiativeUrgency(withDays(0), today), 'due');
    assert.equal(initiativeUrgency(withDays(-1), today), 'due');
  });

  test('no date, completed (legacy won included) and archived initiatives are never tinted', () => {
    assert.equal(initiativeUrgency({ id: 'IN-1', stage: 'pending', nextActionDate: '' }, today), 'none');
    assert.equal(initiativeUrgency(withDays(-3, { stage: 'completed' }), today), 'none');
    assert.equal(initiativeUrgency(withDays(-3, { stage: 'won' }), today), 'none');
    assert.equal(initiativeUrgency(withDays(0, { archivedAt: '2026-11-01T10:00:00.000Z' }), today), 'none');
    assert.equal(initiativeUrgency(null, today), 'none');
  });

  test('describeInitiativeUrgency adds a text cue so color is not the only signal', () => {
    assert.deepEqual(describeInitiativeUrgency(withDays(6), today), { level: 'none', label: '' });
    assert.deepEqual(describeInitiativeUrgency(withDays(5), today), { level: 'soon', label: 'Vence en 5 días' });
    assert.deepEqual(describeInitiativeUrgency(withDays(1), today), { level: 'soon', label: 'Vence mañana' });
    assert.deepEqual(describeInitiativeUrgency(withDays(0), today), { level: 'due', label: 'Vence hoy' });
    assert.deepEqual(describeInitiativeUrgency(withDays(-1), today), { level: 'due', label: 'Vencida hace 1 día' });
    assert.deepEqual(describeInitiativeUrgency(withDays(-4), today), { level: 'due', label: 'Vencida hace 4 días' });
  });
});
