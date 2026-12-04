// Pure helpers for the "Próximas acciones" list on Inicio. The events come from
// `buildCalendarEvents`, so every visibility rule of the Calendario (archived records, completed
// initiatives, closed opportunities, inactive agreements, closed projects, and a record's next
// action date replaced by an action on the same day) applies here unchanged.
import { addDays, buildCalendarEvents, daysBetween, parseIsoDate, toLocalIsoDate } from './calendar.js';
import { expiryCountdown } from './expiry.js';

/** Days after today that the list covers; overdue actions always show. */
export const UPCOMING_ACTIONS_HORIZON_DAYS = 14;

/** Rows the list shows before pointing to the Calendario. */
export const UPCOMING_ACTIONS_LIMIT = 10;

/** Record types of the list, with their badge label and `status-pill` tone. */
export const UPCOMING_ACTION_RECORD_TYPES = Object.freeze({
  initiative: { label: 'Iniciativa', tone: 'green' },
  opportunity: { label: 'Oportunidad', tone: 'violet' },
  agreement: { label: 'Acuerdo Marco', tone: 'amber' },
  delivery_project: { label: 'Proyecto', tone: 'orange' },
});

/** Record type ('initiative', 'opportunity', 'agreement', 'delivery_project') of a calendar event. */
function eventRecordType(event) {
  if (event.type === 'action') return event.entityType;
  return event.type === 'project' ? 'delivery_project' : event.type;
}

/**
 * True for the calendar events that are actions: a record's "Fecha próxima acción" and the dated
 * actions of "Notas y acciones". Milestones, agreement end dates ("Fin de vigencia"), assignment
 * ends and certification renewals are dates, not actions, so they stay in the Calendario only.
 */
export function isUpcomingActionEvent(event) {
  if (!event || event.completed || event.isMilestone) return false;
  if (event.type === 'action') return Boolean(UPCOMING_ACTION_RECORD_TYPES[event.entityType]);
  if (event.type === 'project') return event.key === `project:${event.recordId}:action`;
  return ['initiative', 'opportunity', 'agreement'].includes(event.type) && event.key === `${event.type}:${event.recordId}`;
}

/** 'overdue', 'today' or 'upcoming' for a signed day distance from today. */
export function classifyActionDay(days) {
  if (days < 0) return 'overdue';
  return days === 0 ? 'today' : 'upcoming';
}

/** "Vencida · hace N días", "Hoy", "Mañana" or "En N días". */
export function relativeActionLabel(days) {
  if (days < 0) return `Vencida · hace ${-days} ${days === -1 ? 'día' : 'días'}`;
  if (days === 0) return 'Hoy';
  if (days === 1) return 'Mañana';
  return `En ${days} días`;
}

/** "4/12/2026", the same short Spanish date as `toLocaleDateString('es-ES')`. */
export function formatActionDate(iso) {
  const parts = parseIsoDate(iso);
  return parts ? `${parts.day}/${parts.month + 1}/${parts.year}` : '';
}

/** "1 acción" / "N acciones". */
export function actionCountLabel(count) {
  return `${count} ${count === 1 ? 'acción' : 'acciones'}`;
}

const nameById = (list, id) => (id ? (list || []).find((item) => item?.id === id)?.name || '' : '');

/** Client and responsible of a record, from its own fields or the master data. */
function recordContext(recordType, record, { clients, people }) {
  if (!record) return { client: '', responsible: '' };
  if (recordType === 'opportunity') return { client: record.account || '', responsible: record.owner || '' };
  if (recordType === 'delivery_project') return { client: record.clientName || '', responsible: record.talentName || '' };
  return {
    client: nameById(clients, record.clientId) || record.clientName || '',
    responsible: nameById(people, record.ownerId) || record.assignedUserName || '',
  };
}

/**
 * Pending actions for Inicio: every overdue action plus the ones due in the next `horizonDays`,
 * ordered by date (so overdue first, then today, then upcoming) and cut to `limit` rows.
 * Returns `{ items, total }`, where `total` counts every action inside the horizon.
 */
export function buildUpcomingActions({ initiatives = [], opportunities = [], agreements = [], deliveryProjects = [], actions = [], clients = [], people = [] } = {}, today = new Date(), { horizonDays = UPCOMING_ACTIONS_HORIZON_DAYS, limit = UPCOMING_ACTIONS_LIMIT } = {}) {
  const todayIso = toLocalIsoDate(today);
  const lastDay = addDays(todayIso, horizonDays);
  const records = new Map();
  const register = (type, list) => { for (const item of list || []) if (item) records.set(`${type}:${item.id}`, item); };
  register('initiative', initiatives);
  register('opportunity', opportunities);
  register('agreement', agreements);
  register('delivery_project', deliveryProjects);

  // Completed actions are excluded at the source; milestones are not passed in at all.
  const events = buildCalendarEvents({ initiatives, opportunities, agreements, deliveryProjects, actions }, today, false);
  const rows = events
    .filter((event) => isUpcomingActionEvent(event) && event.date <= lastDay)
    .map((event) => {
      const recordType = eventRecordType(event);
      const record = records.get(`${recordType}:${event.recordId}`);
      const days = daysBetween(todayIso, event.date);
      const actionText = event.type === 'action' ? String(event.title ?? '').trim() : String(record?.nextAction ?? '').trim();
      return {
        key: event.key,
        date: event.date,
        days,
        status: classifyActionDay(days),
        relativeLabel: relativeActionLabel(days),
        // Same "Vence en X días" chip as every "Fecha próxima acción" (red / orange / gray).
        countdown: expiryCountdown(event.date, todayIso, 'nextAction'),
        recordType,
        recordTypeLabel: UPCOMING_ACTION_RECORD_TYPES[recordType].label,
        recordTypeTone: UPCOMING_ACTION_RECORD_TYPES[recordType].tone,
        recordId: event.recordId,
        recordName: record?.title || record?.name || event.recordId,
        actionText,
        ...recordContext(recordType, record, { clients, people }),
        event,
      };
    });
  // `buildCalendarEvents` already sorts by date, so the order is stable within a day.
  return { items: rows.slice(0, Math.max(0, limit)), total: rows.length };
}
