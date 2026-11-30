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
