/** Navigation payload for opening the exact assignment selected from the calendar. */
export function assignmentCalendarNavigation(recordId) {
  const id = String(recordId ?? '').trim();
  return id ? { tab: 'assignments', assignmentTargetId: id } : { tab: 'assignments' };
}

/** Finds an assignment target without excluding completed or expired records. */
export function findAssignmentNavigationTarget(records = [], targetId) {
  if (!targetId) return null;
  return (records || []).find((record) => record?.id === targetId) || null;
}

/**
 * Filters a Personas > Formación navigation sets on its panels: `{ planFilter, certificationFilter }`
 * (undefined = keep the panel's current filter). A report card sends the exact ids behind it
 * (`certificationIds` and `planIds`): each panel gets its own ids as a record filter ({} clears it
 * when it has none), the plan on every year. Any other filter goes to the opened sub-tab only.
 */
export function trainingNavigationFilters(subtab, filter = {}) {
  const certificationIds = Array.isArray(filter?.certificationIds) ? filter.certificationIds : null;
  const planIds = Array.isArray(filter?.planIds) ? filter.planIds : null;
  if (certificationIds || planIds) {
    return {
      planFilter: planIds?.length ? { year: 'all', recordIds: [...planIds] } : {},
      certificationFilter: certificationIds?.length ? { recordIds: [...certificationIds] } : {},
    };
  }
  return {
    planFilter: subtab === 'trainingPlan' ? { ...(filter || {}) } : undefined,
    certificationFilter: subtab === 'talentCertifications' ? { ...(filter || {}) } : undefined,
  };
}
