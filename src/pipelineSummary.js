import { parseAmount } from './money.js';

/** Outcomes that close an opportunity without generating revenue. */
export const NON_REVENUE_OUTCOMES = ['lost', 'discarded'];
/** Outcomes that take an opportunity out of the open pipeline (won deals have their own KPI). */
export const CLOSED_OUTCOMES = ['won', ...NON_REVENUE_OUTCOMES];

/** True for a non-archived opportunity whose outcome still leaves the pipeline open. */
export function isOpenPipelineOpportunity(opportunity) {
  return Boolean(opportunity)
    && !opportunity.archivedAt
    && !opportunity.archived
    && !CLOSED_OUTCOMES.includes(opportunity.outcome);
}

/**
 * Pipeline QE = sum of amount x QA participation / 100 over open (non-archived,
 * not won, lost or discarded) Opportunities. Initiatives never contribute, and view filters
 * are not applied by callers: the KPI is global.
 */
export function computePipelineQe(opportunities) {
  return (opportunities || []).filter(isOpenPipelineOpportunity).reduce((total, item) => total + computeQeAmount(item), 0);
}

/** QE amount for one Opportunity: estimated amount x QA participation / 100. */
export function computeQeAmount(opportunity) {
  const qaPercent = Number(opportunity.qaPercent) || 0;
  return (parseAmount(opportunity.amount) * qaPercent) / 100;
}

/**
 * Probability-weighted amount for one Opportunity: QE amount x probability / 100,
 * or null when no probability exists.
 */
export function computeWeightedAmount(opportunity) {
  const { probability } = opportunity;
  if (probability === null || probability === undefined || probability === '') return null;
  const numeric = Number(probability);
  if (Number.isNaN(numeric)) return null;
  return (computeQeAmount(opportunity) * numeric) / 100;
}

/**
 * Separate metric: sum of weighted amounts over open Opportunities that have a
 * probability. Returns null when none has one. Never added to Pipeline QE.
 */
export function computeWeightedPipeline(opportunities) {
  let total = null;
  for (const item of (opportunities || []).filter(isOpenPipelineOpportunity)) {
    const weighted = computeWeightedAmount(item);
    if (weighted !== null) total = (total ?? 0) + weighted;
  }
  return total;
}

/**
 * Won Opportunities: total estimated amount and count, excluding archived records.
 * Kept separate from the open pipeline so a won deal never inflates it.
 */
export function computeWonPipeline(opportunities) {
  let amount = 0;
  let count = 0;
  for (const item of opportunities || []) {
    if (!item || item.archivedAt || item.archived || item.outcome !== 'won') continue;
    amount += parseAmount(item.amount);
    count += 1;
  }
  return { amount, count };
}
