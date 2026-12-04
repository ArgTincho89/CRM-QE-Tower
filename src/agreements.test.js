import assert from 'node:assert/strict';
import test from 'node:test';
import { agreementExpiryDate, filterAgreements, matchesAgreementQuery } from './agreements.js';

const clients = [{ id: 'c1', name: 'Acme' }];
const people = [{ id: 'p1', name: 'Lucía' }];
const agreements = [
  { id: 'a1', title: 'Marco QA', registryId: 'ERP-2026/77', clientId: 'c1', ownerId: 'p1', notes: '' },
  { id: 'a2', title: 'Soporte', registryId: '', clientId: '', ownerId: '', notes: 'renovación anual' },
];

test('agreement search matches the registry id case-insensitively', () => {
  assert.deepEqual(filterAgreements(agreements, 'erp-2026', clients, people).map((item) => item.id), ['a1']);
  assert.equal(matchesAgreementQuery(agreements[1], 'ERP', clients, people), false);
});

test('agreement search also matches title, client, owner and notes, and an empty query keeps all', () => {
  assert.deepEqual(filterAgreements(agreements, 'acme', clients, people).map((item) => item.id), ['a1']);
  assert.deepEqual(filterAgreements(agreements, 'lucía', clients, people).map((item) => item.id), ['a1']);
  assert.deepEqual(filterAgreements(agreements, 'renovación', clients, people).map((item) => item.id), ['a2']);
  assert.equal(filterAgreements(agreements, '  ', clients, people).length, 2);
});

test('only active, not archived agreements feed the expiry countdown', () => {
  assert.equal(agreementExpiryDate({ status: 'active', endDate: '2026-12-31' }), '2026-12-31');
  assert.equal(agreementExpiryDate({ endDate: '2026-12-31' }), '2026-12-31', 'missing status counts as active');
  assert.equal(agreementExpiryDate({ status: 'inactive', endDate: '2026-12-31' }), '');
  assert.equal(agreementExpiryDate({ status: 'active', archivedAt: '2026-11-01T10:00:00Z', endDate: '2026-12-31' }), '');
  assert.equal(agreementExpiryDate(null), '');
});
