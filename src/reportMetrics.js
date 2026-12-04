// Pure helpers of the "Informes" page.
import { opportunityOutcomes } from './data.js';

/** Outcome columns of the monthly table, as [outcome id, plural Spanish label]. */
export const reportOutcomeColumns = opportunityOutcomes.map((outcome) => [outcome.id, `${outcome.label}s`]);

/**
 * Counts of open (no outcome) and closed opportunities per outcome. Archived opportunities are
 * left out, as in every CRM QE metric.
 */
export function summarizeOpportunityOutcomes(opportunities) {
  const summary = { open: 0, ...Object.fromEntries(opportunityOutcomes.map((outcome) => [outcome.id, 0])) };
  for (const item of opportunities || []) {
    if (!item || item.archivedAt || item.archived) continue;
    if (!item.outcome) summary.open += 1;
    else if (Object.hasOwn(summary, item.outcome)) summary[item.outcome] += 1;
  }
  return summary;
}

/** Inclusive ISO date range ('YYYY-MM-DD') of a 'YYYY-MM' period, for date filters. */
export function monthFilterRange(period) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(period || ''));
  if (!match) return { from: '', to: '' };
  const lastDay = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(lastDay).padStart(2, '0')}` };
}

const objectOrEmpty = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const listOf = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);
const textOf = (value) => (value === null || value === undefined || typeof value === 'object' ? '' : String(value));
const amountOf = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};
const optionalAmount = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

function opportunityItem(item) {
  return { ...item, id: textOf(item.id), title: textOf(item.title), client: textOf(item.client) || 'Sin cliente', typeLabel: textOf(item.typeLabel) || 'Sin tipo', amount: amountOf(item.amount), qeAmount: amountOf(item.qeAmount), closeDate: textOf(item.closeDate) };
}

function initiativeItem(item) {
  return { ...item, id: textOf(item.id), title: textOf(item.title), stageLabel: textOf(item.stageLabel) || textOf(item.stage) || '—' };
}

function agreementItem(item) {
  return { ...item, id: textOf(item.id), title: textOf(item.title), client: textOf(item.client), endDate: textOf(item.endDate), amount: amountOf(item.amount) };
}

/** Count of a stored block: its own `count` when it is a number, else the number of its items. */
const countOf = (value, items) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : items.length);

/**
 * Monthly report payload (live or stored snapshot) in the shape the renderer expects, or null when
 * it is not an object at all. Snapshots are written once and never regenerated, so older ones (or
 * ones built from resynced legacy data) can miss whole blocks (e.g. `pipeline.opportunityIds`,
 * added later), hold null amounts or null list entries: every list becomes an array of objects,
 * every amount a number and every label a string, so one incomplete snapshot never breaks the page.
 */
export function normalizeMonthlyReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
  const initiatives = objectOrEmpty(report.initiatives);
  const opportunities = objectOrEmpty(report.opportunities);
  const created = objectOrEmpty(opportunities.created);
  const createdItems = listOf(created.items).map(opportunityItem);
  const storedResults = objectOrEmpty(opportunities.results);
  const results = Object.fromEntries(opportunityOutcomes.map((outcome) => {
    const result = objectOrEmpty(storedResults[outcome.id]);
    const items = listOf(result.items).map(opportunityItem);
    return [outcome.id, { count: countOf(result.count, items), amount: amountOf(result.amount), qeAmount: amountOf(result.qeAmount), items }];
  }));
  const pipeline = objectOrEmpty(report.pipeline);
  const opportunityIds = Array.isArray(pipeline.opportunityIds) ? pipeline.opportunityIds.filter((id) => typeof id === 'string' && id) : [];
  const agreements = objectOrEmpty(report.agreements);
  const horizonDays = Number(agreements.horizonDays);
  const period = textOf(report.period);
  return {
    ...report,
    period,
    label: textOf(report.label) || period || 'Periodo sin nombre',
    initiatives: {
      worked: listOf(initiatives.worked).map(initiativeItem),
      created: listOf(initiatives.created).map(initiativeItem),
      completed: listOf(initiatives.completed).map(initiativeItem),
    },
    opportunities: {
      created: {
        count: countOf(created.count, createdItems),
        amount: amountOf(created.amount),
        qeAmount: amountOf(created.qeAmount),
        byType: listOf(created.byType).map((item) => ({ ...item, label: textOf(item.label) || 'Sin tipo', count: amountOf(item.count), amount: amountOf(item.amount), qeAmount: amountOf(item.qeAmount) })),
        items: createdItems,
      },
      results,
    },
    pipeline: { count: countOf(pipeline.count, opportunityIds), opportunityIds, qeAmount: amountOf(pipeline.qeAmount), weightedAmount: optionalAmount(pipeline.weightedAmount) },
    agreements: {
      created: listOf(agreements.created).map(agreementItem),
      endingSoon: listOf(agreements.endingSoon).map(agreementItem),
      horizonDays: Number.isFinite(horizonDays) && horizonDays > 0 ? horizonDays : 90,
    },
    topClients: listOf(report.topClients).map((item) => ({ ...item, client: textOf(item.client) || 'Sin cliente', count: amountOf(item.count), amount: amountOf(item.amount), qeAmount: amountOf(item.qeAmount) })),
  };
}

/** True when the entry carries a report object the renderer can show once normalized. */
export function isMonthlyReportEntryValid(entry) {
  return normalizeMonthlyReport(entry?.report) !== null;
}
