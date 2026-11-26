import { opportunityOutcomes, opportunityTypes } from './data.js';

/** Label and tone for an opportunity outcome (accepts id or label); null when there is no outcome. */
export function describeOpportunityOutcome(value) {
  if (!value) return null;
  const normalized = String(value).trim().toLowerCase();
  const match = opportunityOutcomes.find((outcome) => outcome.id === normalized || outcome.label.toLowerCase() === normalized);
  return match ? { label: match.label, tone: match.tone } : { label: String(value), tone: 'gray' };
}

/** Searchable text for the opportunity management table; archived view also searches the archiver. */
export function matchesOpportunityQuery(item, query, archivedView = false) {
  const parts = [item.id, item.number, item.registryId, item.title, opportunityClientLabel(item), item.tower, item.owner, item.bidManager, item.due, item.closureReason];
  if (archivedView) parts.push(item.archivedByName);
  return parts.join(' ').toLowerCase().includes(String(query || '').trim().toLowerCase());
}

export function filterOpportunityRecords(active, archived, query, archivedView) {
  return (archivedView ? archived : active).filter((item) => matchesOpportunityQuery(item, query, archivedView));
}

/**
 * Result-stage rules. Returns a Spanish error message, or '' when the form is valid.
 * Outcome and resolution date are required in `result`; non-won outcomes need a closure reason.
 */
export function validateOpportunityResult({ stage, outcome, resolutionDate, closureReason }) {
  if (stage !== 'result') return '';
  if (!outcome) return 'Selecciona el resultado (Ganada, Perdida o Descartada).';
  if (!resolutionDate) return 'La etapa Resultado requiere una fecha de resolución.';
  if (outcome !== 'won' && !String(closureReason || '').trim()) return 'Indica el motivo de pérdida o descarte.';
  return '';
}

/** Final opportunity stage; opportunities there are closed and no longer count as active. */
export const RESULT_OPPORTUNITY_STAGE = 'result';

/** True for an opportunity still in play: not archived and not in the Resultado stage. */
export function isActiveOpportunity(item) {
  return Boolean(item) && !item.archivedAt && !item.archived && item.stage !== RESULT_OPPORTUNITY_STAGE;
}

export const MISSING_OPPORTUNITY_TYPE_LABEL = 'Sin tipo';

/**
 * Display data for an opportunity type id. Legacy records (no type, or an unknown value)
 * resolve to a muted "Sin tipo" descriptor so the UI never shows a raw id.
 */
export function describeOpportunityType(id) {
  const type = opportunityTypes.find((item) => item.id === id);
  if (!type) return { id: '', label: MISSING_OPPORTUNITY_TYPE_LABEL, tone: 'gray', missing: true };
  return { id: type.id, label: type.label, tone: type.tone, missing: false };
}

/** Returns a Spanish error message, or '' when the type is one of the allowed ids. */
export function validateOpportunityType(value) {
  if (!value) return 'Este campo es obligatorio';
  return opportunityTypes.some((item) => item.id === value)
    ? ''
    : 'Selecciona el tipo de oportunidad (Pliego, Oferta o Dotación de personal).';
}

/** Staffing requests may arrive before a client exists: their client is optional. */
export const STAFFING_OPPORTUNITY_TYPE = 'staffing';

/** Shown wherever an opportunity has no client (staffing records, legacy rows). */
export const NO_CLIENT_LABEL = 'Sin cliente';

/** Mirrors the API: Pliego and Oferta need a client; Staffing and a missing type do not. */
export function isClientRequired(opportunityType) {
  return Boolean(opportunityType) && opportunityType !== STAFFING_OPPORTUNITY_TYPE;
}

/** Form label of the `number` field: staffing requests carry a ticket number. */
export function opportunityNumberLabel(opportunityType) {
  return opportunityType === STAFFING_OPPORTUNITY_TYPE ? 'Número de ticket' : 'Número de oportunidad';
}

/** Client display name, or "Sin cliente" when the opportunity has none. */
export function opportunityClientLabel(item) {
  return String(item?.account || '').trim() || NO_CLIENT_LABEL;
}

/**
 * Mirrors the API rule: the client is checked only when the type or the client is set or
 * changed, so untouched legacy records without a client stay editable. Returns a Spanish error
 * message, or '' when valid.
 */
export function validateOpportunityClient(form, original = {}) {
  if (!isClientRequired(form.opportunityType) || form.clientId) return '';
  const untouchedLegacy = Boolean(original.id) && original.opportunityType === form.opportunityType && !original.clientId;
  return untouchedLegacy ? '' : 'Selecciona el cliente: es obligatorio salvo en oportunidades de Staffing.';
}

export const INTERNAL_INITIATIVE_ORIGIN = 'Iniciativa interna';

/** Only the internal-initiative origin links an opportunity to its source initiative. */
export function requiresOriginInitiative(origin) {
  return origin === INTERNAL_INITIATIVE_ORIGIN;
}

/** Changing the origin away from an internal initiative drops the initiative link. */
export function applyOriginChange(form, origin) {
  return { ...form, origin, initiativeId: requiresOriginInitiative(origin) ? form.initiativeId : '' };
}

/**
 * Mirrors the API rule: an internal-initiative origin needs a linked initiative whenever the
 * origin or link is set or changed. Untouched legacy records (same origin, still unlinked) pass.
 * Returns a Spanish error message, or '' when valid.
 */
export function validateOriginInitiative(form, original = {}) {
  if (!requiresOriginInitiative(form.origin) || form.initiativeId) return '';
  const untouchedLegacy = Boolean(original.id) && original.origin === form.origin && !original.initiativeId;
  return untouchedLegacy ? '' : 'Selecciona la iniciativa de origen para el origen «Iniciativa interna».';
}

/** Selectable source initiatives: non-archived ones, plus the current link even if archived. */
export function originInitiativeOptions(initiatives, currentId = '') {
  return (initiatives || []).filter((item) => !item.archivedAt || item.id === currentId);
}
