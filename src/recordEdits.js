const normalizeText = (value) => String(value ?? '').trim();
const normalizeOptional = (value) => String(value ?? '').trim();

export async function updateIfChanged(current, submitted, createPayload, update) {
  const payload = createPayload(current, submitted);
  if (payload === null) return { changed: false };
  return { changed: true, result: await update(payload) };
}

export function getActionEditPayload(current, submitted, supportsMilestones) {
  if (!current || !submitted) return null;
  const text = normalizeText(submitted.text);
  const currentText = normalizeText(current.text);
  const currentDueDate = normalizeOptional(current.dueDate);
  const dueDate = normalizeOptional(submitted.dueDate);
  const currentStatus = current.status;
  const status = submitted.status;
  const currentMilestoneId = normalizeOptional(current.milestoneId);
  const milestoneId = normalizeOptional(submitted.milestoneId);

  const changed = text !== currentText || (current.kind === 'action' && (
    dueDate !== currentDueDate
    || status !== currentStatus
    || (supportsMilestones && milestoneId !== currentMilestoneId)
  ));
  if (!changed) return null;

  return {
    text,
    ...(current.kind === 'action' ? { dueDate, status, ...(supportsMilestones ? { milestoneId } : {}) } : {}),
  };
}

export function getMilestoneEditPayload(current, submitted) {
  if (!current || !submitted) return null;
  const title = normalizeText(submitted.title);
  const dueDate = normalizeOptional(submitted.dueDate);
  if (title === normalizeText(current.title) && dueDate === normalizeOptional(current.dueDate)) return null;
  return { title, dueDate };
}

export function getCommentEditBody(current, submitted) {
  if (current == null || submitted == null) return null;
  const body = normalizeText(submitted);
  return body === normalizeText(current) ? null : body;
}
