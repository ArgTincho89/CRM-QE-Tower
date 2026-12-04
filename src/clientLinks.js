/**
 * "Vínculos" column of Datos Maestros › Clientes: how many opportunities, initiatives, framework
 * agreements and delivery projects reference each client. Archived records count too, matching the
 * server rule that blocks deleting a client while anything references it.
 * Pure: it only takes the record lists already loaded by the app.
 */

const SOURCES = [
  ['opportunities', 'opportunities'],
  ['initiatives', 'initiatives'],
  ['agreements', 'agreements'],
  ['deliveryProjects', 'projects'],
];

const emptyCounts = () => ({ opportunities: 0, initiatives: 0, agreements: 0, projects: 0, total: 0 });

/** Map of clientId → { opportunities, initiatives, agreements, projects, total }. */
export function clientLinkCounts(sources = {}) {
  const counts = new Map();
  for (const [source, key] of SOURCES) {
    for (const record of sources[source] || []) {
      const clientId = record?.clientId;
      if (!clientId) continue;
      if (!counts.has(clientId)) counts.set(clientId, emptyCounts());
      const entry = counts.get(clientId);
      entry[key] += 1;
      entry.total += 1;
    }
  }
  return counts;
}

/** Short label such as "2 oport. · 1 inic. · 1 acuerdo · 1 proy."; zero counts are omitted. */
export function formatClientLinks(counts) {
  if (!counts) return 'Sin vínculos';
  const parts = [
    counts.opportunities ? `${counts.opportunities} oport.` : '',
    counts.initiatives ? `${counts.initiatives} inic.` : '',
    counts.agreements ? `${counts.agreements} ${counts.agreements === 1 ? 'acuerdo' : 'acuerdos'}` : '',
    counts.projects ? `${counts.projects} proy.` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Sin vínculos';
}
