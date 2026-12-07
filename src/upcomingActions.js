// Pure helpers for the "Próximos vencimientos" panel. Calendar events preserve the same strict
// dates, lifecycle rules and module-visible owners as the full calendar.
import { addDays, buildCalendarEvents, daysBetween, parseIsoDate, toLocalIsoDate } from './calendar.js';
import { PLAN_STATUS_DEFAULTS } from './people.js';
import { expiryCountdown } from './expiry.js';

/** Number of calendar days after today in the inclusive due-date window. */
export const UPCOMING_ACTIONS_HORIZON_DAYS = 10;

/** Record types of the list, with their badge label and `status-pill` tone. */
export const UPCOMING_ACTION_RECORD_TYPES = Object.freeze({
  initiative: { label: 'Iniciativa', tone: 'green' },
  opportunity: { label: 'Oportunidad', tone: 'violet' },
  agreement: { label: 'Acuerdo Marco', tone: 'amber' },
  delivery_project: { label: 'Proyecto', tone: 'orange' },
  assignment: { label: 'Asignación', tone: 'rose' },
  certification: { label: 'Certificación', tone: 'indigo' },
  training_plan: { label: 'Plan de formación', tone: 'blue' },
});

/** Record type of a calendar event, normalized to the upcoming panel's labels. */
function eventRecordType(event) {
  if (event.type === 'action') return event.entityType;
  return event.type === 'project' ? 'delivery_project' : event.type;
}

/**
 * True for the supported date-bearing commitments rendered on Inicio. Completed calendar events
 * and actions owned by unsupported modules are omitted.
 */
export function isUpcomingActionEvent(event) {
  if (!event || event.completed) return false;
  if (event.type === 'action') return Boolean(UPCOMING_ACTION_RECORD_TYPES[event.entityType]);
  return ['initiative', 'opportunity', 'agreement', 'project', 'assignment', 'certification', 'training_plan'].includes(event.type);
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

/** "1 vencimiento" / "N vencimientos". */
export function actionCountLabel(count) {
  return `${count} ${count === 1 ? 'vencimiento' : 'vencimientos'}`;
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
 * Due commitments for Inicio, from today through `horizonDays` inclusive, ordered by date with no
 * row cap. Past-due items belong to the Alerts panel instead of this window.
 */
export function buildUpcomingActions({ initiatives = [], opportunities = [], agreements = [], deliveryProjects = [], assignments = [], actions = [], milestones = [], certifications = [], trainingPlans = [], clients = [], people = [] } = {}, today = new Date(), { horizonDays = UPCOMING_ACTIONS_HORIZON_DAYS } = {}) {
  const todayIso = toLocalIsoDate(today);
  const lastDay = addDays(todayIso, horizonDays);
  const records = new Map();
  const register = (type, list) => { for (const item of list || []) if (item) records.set(`${type}:${item.id}`, item); };
  register('initiative', initiatives);
  register('opportunity', opportunities);
  register('agreement', agreements);
  register('delivery_project', deliveryProjects);
  register('assignment', assignments);
  register('certification', certifications);

  const events = buildCalendarEvents({ initiatives, opportunities, agreements, deliveryProjects, assignments, actions, milestones, certifications }, today, false);
  for (const project of deliveryProjects || []) {
    if (!project?.endDate || !['Planificado', 'En curso', 'En pausa'].includes(project.status)) continue;
    if (parseIsoDate(project.endDate)) events.push({ key: `project:${project.id}:end`, type: 'project', entityType: 'delivery_project', recordId: project.id, title: `Fin de proyecto: ${project.name || project.id}`, label: `Fin de proyecto: ${project.name || project.id}`, description: `Proyecto ${project.name || project.id}: fecha fin`, date: project.endDate, completed: false });
  }
  for (const plan of trainingPlans || []) {
    if (!plan || ![PLAN_STATUS_DEFAULTS[0], PLAN_STATUS_DEFAULTS[1]].includes(plan.status)) continue;
    for (const [field, label] of [['plannedEndDate', 'Fin previsto'], ['expiryDate', 'Caducidad']]) {
      const date = String(plan[field] ?? '').trim();
      if (parseIsoDate(date)) events.push({ key: `training-plan:${plan.id}:${field}`, type: 'training_plan', entityType: 'training_plan', recordId: plan.id, title: `${label}: ${plan.courseLabel || plan.courseName || plan.task || 'Plan de formación'}`, label: `${label}: ${plan.courseLabel || plan.courseName || plan.task || 'Plan de formación'}`, description: `${plan.talentName || 'Talento'} · ${plan.courseLabel || plan.courseName || plan.task || 'Plan de formación'}: ${label.toLowerCase()}`, date, completed: false });
    }
  }
  const rows = events
    .filter((event) => isUpcomingActionEvent(event) && event.date >= todayIso && event.date <= lastDay)
    .map((event) => {
      const recordType = eventRecordType(event);
      const record = records.get(`${recordType}:${event.recordId}`) || (recordType === 'delivery_project' ? deliveryProjects.find((item) => item.id === event.recordId) : null) || (recordType === 'training_plan' ? trainingPlans.find((item) => item.id === event.recordId) : null);
      const days = daysBetween(todayIso, event.date);
      const isNextActionEvent = event.type === 'project'
        ? event.key === `project:${event.recordId}:action`
        : ['initiative', 'opportunity', 'agreement'].includes(event.type) && event.key === `${event.type}:${event.recordId}`;
      const actionText = event.type === 'action' ? String(event.title ?? '').trim()
        : event.isMilestone ? `Hito: ${event.title || 'Sin descripción'}`
          : isNextActionEvent ? String(record?.nextAction || event.description || event.label || event.title || '').trim()
            : event.key?.endsWith(':end') || event.type === 'training_plan' ? String(event.title ?? '').trim()
              : event.type === 'assignment' ? String(event.label ?? '').trim()
                : event.type === 'certification' ? `Renovación: ${event.title || ''}` : '';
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
        recordName: record?.title || record?.name || record?.courseLabel || record?.courseName || event.recordId,
        actionText,
        ...recordContext(recordType, record, { clients, people }),
        event,
      };
  });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  return { items: rows, total: rows.length };
}
