import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientLinkCounts, formatClientLinks } from './clientLinks.js';

const sources = {
  opportunities: [{ clientId: 'c1' }, { clientId: 'c1', archived: true }, { clientId: 'c2' }, {}],
  initiatives: [{ clientId: 'c1' }],
  agreements: [{ clientId: 'c1' }, { clientId: 'c1' }],
  deliveryProjects: [{ clientId: 'c1' }, null],
};

test('counts every record linked to each client, archived ones included', () => {
  const counts = clientLinkCounts(sources);
  assert.deepEqual(counts.get('c1'), { opportunities: 2, initiatives: 1, agreements: 2, projects: 1, total: 6 });
  assert.deepEqual(counts.get('c2'), { opportunities: 1, initiatives: 0, agreements: 0, projects: 0, total: 1 });
  assert.equal(counts.get('unknown'), undefined);
});

test('formats the non-zero links with abbreviated labels and singular/plural agreements', () => {
  assert.equal(formatClientLinks({ opportunities: 2, initiatives: 1, agreements: 1, projects: 1 }), '2 oport. · 1 inic. · 1 acuerdo · 1 proy.');
  assert.equal(formatClientLinks({ opportunities: 0, initiatives: 0, agreements: 3, projects: 0 }), '3 acuerdos');
  assert.equal(formatClientLinks(undefined), 'Sin vínculos');
  assert.equal(formatClientLinks({ opportunities: 0, initiatives: 0, agreements: 0, projects: 0 }), 'Sin vínculos');
});

test('tolerates missing sources', () => {
  assert.equal(clientLinkCounts({}).size, 0);
});
