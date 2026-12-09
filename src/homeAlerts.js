import { isOpenActionRecord, parseIsoDate, toLocalIsoDate } from './calendar.js';
import { assignmentPeakAllocation, overAllocatedTalents } from './people.js';

const ACTION_MODULES = Object.freeze({ initiative: 'initiatives', opportunity: 'opportunities', agreement: 'agreements', delivery_project: 'projects' });
const isCompletedAssignment = (assignment) => Boolean(String(assignment?.completedDate ?? assignment?.completed_date ?? '').trim());

function currentAndFutureAssignments(assignments, today) {
  return (assignments || []).filter((item) => {
    if (!item || isCompletedAssignment(item)) return false;
    const start = String(item.startDate ?? item.start_date ?? '').trim();
    const end = String(item.endDate ?? item.end_date ?? '').trim();
    if ((start && !parseIsoDate(start)) || (end && !parseIsoDate(end))) return false;
    if (start && end && end < start) return false;
    return !end || end >= today;
  });
}

/** Derives only actionable anomalies from collections the caller is authorized to load. */
export function deriveHomeAlerts({
  allowedModules = [], initiatives = [], opportunities = [], agreements = [], deliveryProjects = [],
  assignments = [], actions = [], milestones = [],
} = {}, today = new Date()) {
  const allowed = new Set(allowedModules);
  const todayIso = toLocalIsoDate(today);
  const alerts = [];

  if (allowed.has('people')) {
    const assignmentsInScope = currentAndFutureAssignments(assignments, todayIso);
    for (const overAllocated of overAllocatedTalents(assignmentsInScope)) {
      const evidence = assignmentsInScope.filter((item) => item.talentId === overAllocated.talentId);
      const peak = assignmentPeakAllocation(evidence, overAllocated.talentId);
      const target = evidence.find((item) => item.id) || null;
      alerts.push({
        id: `allocation:${overAllocated.talentId}`, kind: 'allocation',
        title: `Dedicación superior al 100 % · ${overAllocated.talentName || 'Talento'}`,
        description: `Pico concurrente de asignación: ${peak} %.`,
        event: target ? { type: 'assignment', entityType: 'assignment', recordId: target.id } : null,
      });
    }
    for (const item of assignments || []) {
      const start = String(item?.startDate ?? item?.start_date ?? '').trim();
      const end = String(item?.endDate ?? item?.end_date ?? '').trim();
      if (!item || isCompletedAssignment(item) || (start && !parseIsoDate(start)) || !parseIsoDate(end) || (start && end < start) || end >= todayIso) continue;
      alerts.push({
        id: `assignment-ended:${item.id}`, kind: 'assignment-ended',
        title: `Asignación finalizada sin marcar · ${item.talentName || 'Talento'}`,
        description: `La asignación terminó el ${end} y no tiene fecha de finalización registrada.`,
        event: { type: 'assignment', entityType: 'assignment', recordId: item.id },
      });
    }
  }

  const records = new Map();
  const register = (type, list) => { for (const item of list || []) if (item?.id) records.set(`${type}:${item.id}`, item); };
  if (allowed.has('initiatives')) register('initiative', initiatives);
  if (allowed.has('opportunities')) register('opportunity', opportunities);
  if (allowed.has('agreements')) register('agreement', agreements);
  if (allowed.has('projects')) register('delivery_project', deliveryProjects);

  for (const action of actions || []) {
    const module = ACTION_MODULES[action?.entityType];
    if (!module || !allowed.has(module) || action.kind !== 'action' || action.status !== 'pending') continue;
    const due = String(action.dueDate ?? '').trim();
    const record = records.get(`${action.entityType}:${action.entityId}`);
    if (!record || !parseIsoDate(due) || due >= todayIso || !isOpenActionRecord(action.entityType, record)) continue;
    alerts.push({
      id: `overdue-action:${action.id}`, kind: 'overdue-action',
      title: `Acción vencida · ${record.title || record.name || record.id}`,
      description: `${String(action.text ?? '').trim() || 'Acción pendiente'} · vencía el ${due}.`,
      event: { type: 'action', entityType: action.entityType, recordId: action.entityId },
    });
  }

  for (const milestone of milestones || []) {
    if (!milestone || milestone.completed) continue;
    const recordType = milestone.projectId ? 'delivery_project' : 'opportunity';
    const module = ACTION_MODULES[recordType];
    if (!module || !allowed.has(module)) continue;
    const recordId = milestone.projectId || milestone.opportunityId;
    const record = records.get(`${recordType}:${recordId}`);
    const due = String(milestone.dueDate ?? '').trim();
    if (!record || !isOpenActionRecord(recordType, record) || !parseIsoDate(due) || due >= todayIso) continue;
    alerts.push({
      id: `overdue-milestone:${milestone.id}`, kind: 'overdue-milestone',
      title: `Hito vencido · ${record.title || record.name || record.id}`,
      description: `${String(milestone.title ?? '').trim() || 'Hito sin descripción'} · vencía el ${due}.`,
      event: { type: recordType === 'delivery_project' ? 'project' : 'opportunity', entityType: recordType, recordId, isMilestone: true, milestoneId: milestone.id },
    });
  }

  for (const [recordType, module, collection] of [
    ['initiative', 'initiatives', initiatives], ['opportunity', 'opportunities', opportunities],
    ['agreement', 'agreements', agreements], ['delivery_project', 'projects', deliveryProjects],
  ]) {
    if (!allowed.has(module)) continue;
    for (const record of collection || []) {
      const due = String(record?.nextActionDate ?? '').trim();
      if (!record || !isOpenActionRecord(recordType, record) || !parseIsoDate(due) || due >= todayIso) continue;
      const representedByPendingAction = (actions || []).some((action) => action?.entityType === recordType
        && action.entityId === record.id && action.kind === 'action' && action.status === 'pending'
        && String(action.dueDate ?? '').trim() === due);
      if (representedByPendingAction) continue;
      const eventType = recordType === 'delivery_project' ? 'project' : recordType;
      alerts.push({
        id: `overdue-next-action:${recordType}:${record.id}`, kind: 'overdue-action',
        title: `Próxima acción vencida · ${record.title || record.name || record.id}`,
        description: `La próxima acción vencía el ${due}.`,
        event: { type: eventType, entityType: recordType, recordId: record.id },
      });
    }
  }

  if (allowed.has('agreements')) {
    for (const agreement of agreements || []) {
      const end = String(agreement?.endDate ?? '').trim();
      if (!agreement || agreement.archivedAt || (agreement.status && agreement.status !== 'active') || !parseIsoDate(end) || end >= todayIso) continue;
      alerts.push({
        id: `expired-agreement:${agreement.id}`, kind: 'expired-agreement',
        title: `Acuerdo marco vencido · ${agreement.title || agreement.id}`,
        description: `La vigencia terminó el ${end}.`,
        event: { type: 'agreement', entityType: 'agreement', recordId: agreement.id },
      });
    }
  }

  return alerts;
}
