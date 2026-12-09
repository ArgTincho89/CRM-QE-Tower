const API_BASE = '/api';

export class ApiError extends Error {
  constructor(status, code, message, field = undefined) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    // Validation errors may name the request field that failed (e.g. `title`).
    if (field) this.field = field;
  }
}

async function request(path, { method = 'GET', body, rawBody, headers = {} } = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { ...headers },
  };

  if (rawBody !== undefined) {
    init.body = rawBody;
  } else if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ApiError(0, 'network_error', 'No hay conexión con el servidor.');
  }

  const text = await response.text();
  let payload = null;
  if (text !== '') {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const code = payload?.error?.code || `http_${response.status}`;
    const message = payload?.error?.message || 'Ha ocurrido un error inesperado.';
    throw new ApiError(response.status, code, message, typeof payload?.error?.field === 'string' ? payload.error.field : undefined);
  }

  return payload;
}

export const getVersion = () => request('/version');
export const getMe = () => request('/me');
export const recordSessionActivity = () => request('/auth/activity', { method: 'POST', body: {} });
export const login = (body) => request('/auth/login', { method: 'POST', body });
export const register = (body) => request('/auth/register', { method: 'POST', body });
export const logout = () => request('/auth/logout', { method: 'POST' });
// Own password: the current password is always required (also in the forced change after a reset).
export const changeOwnPassword = (body) => request('/me/password', { method: 'POST', body });
// "Usuarios y perfiles" (requires that module's permission).
export const listAdminUsers = () => request('/admin/users');
export const createAdminUser = (body) => request('/admin/users', { method: 'POST', body });
export const updateAdminUser = (id, body) => request(`/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const resetAdminUserPassword = (id, body) => request(`/admin/users/${encodeURIComponent(id)}/reset-password`, { method: 'POST', body });
export const listProfiles = () => request('/admin/profiles');
export const listAdminScopeOptions = () => request('/admin/scope-options');
export const exportAdminUserData = (id) => request(`/admin/users/${encodeURIComponent(id)}/export`);
export const anonymizeAdminUser = (id) => request(`/admin/users/${encodeURIComponent(id)}/anonymize`, { method: 'POST', body: {} });
export const anonymizeAdminTalent = (id) => request(`/admin/talents/${encodeURIComponent(id)}/anonymize`, { method: 'POST', body: {} });
export const createProfile = (body) => request('/admin/profiles', { method: 'POST', body });
export const updateProfile = (id, body) => request(`/admin/profiles/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const deleteProfile = (id) => request(`/admin/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listOpportunities = () => request('/opportunities');
export const listArchivedOpportunities = () => request('/opportunities?archived=1');
export const createOpportunity = (body) => request('/opportunities', { method: 'POST', body });
export const updateOpportunity = (id, body) =>
  request(`/opportunities/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const archiveOpportunity = (id) => request(`/opportunities/${encodeURIComponent(id)}/archive`, { method: 'POST' });
export const restoreOpportunity = (id) => request(`/opportunities/${encodeURIComponent(id)}/restore`, { method: 'POST' });
export const deleteOpportunity = (id) => request(`/opportunities/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listEvents = (id, { limit } = {}) => {
  const query = limit ? `?limit=${encodeURIComponent(limit)}` : '';
  return request(`/opportunities/${encodeURIComponent(id)}/events${query}`);
};
export const listInitiativeEvents = (id) => request(`/initiatives/${encodeURIComponent(id)}/events`);
export const listAgreementEvents = (id) => request(`/agreements/${encodeURIComponent(id)}/events`);
export const listClients = () => request('/clients');
export const createClient = (body) => request('/clients', { method: 'POST', body });
export const updateClient = (id, body) => request(`/clients/${encodeURIComponent(id)}`, { method: 'PATCH', body });
// Deactivation keeps the record and its links; DELETE removes it only when nothing references it.
export const deactivateClient = (id) => request(`/clients/${encodeURIComponent(id)}`, { method: 'PATCH', body: { active: false } });
export const deleteClient = (id) => request(`/clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listTowers = () => request('/towers');
export const createTower = (body) => request('/towers', { method: 'POST', body });
export const updateTower = (id, body) => request(`/towers/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const deleteTower = (id) => request(`/towers/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listServices = () => request('/services');
export const createService = (body) => request('/services', { method: 'POST', body });
export const updateService = (id, body) => request(`/services/${encodeURIComponent(id)}`, { method: 'PATCH', body });
// Deactivation keeps the record and its links; DELETE removes it only when nothing references it.
export const deactivateService = (id) => request(`/services/${encodeURIComponent(id)}`, { method: 'PATCH', body: { active: false } });
export const deleteService = (id) => request(`/services/${encodeURIComponent(id)}`, { method: 'DELETE' });
// Fiscal years ("ejercicios") group the service catalog; `copyFromYear` copies that year's active services.
export const listServiceYears = () => request('/service-years');
export const createServiceYear = (body) => request('/service-years', { method: 'POST', body });
// Removes the year only while it has no services; otherwise the server answers 409.
export const deleteServiceYear = (year) => request(`/service-years/${encodeURIComponent(year)}`, { method: 'DELETE' });
export const listLobs = () => request('/lobs');
export const createLob = (body) => request('/lobs', { method: 'POST', body });
export const updateLob = (id, body) => request(`/lobs/${encodeURIComponent(id)}`, { method: 'PATCH', body });
// Deactivation keeps the record and its links; DELETE removes it only when nothing references it.
export const deactivateLob = (id) => request(`/lobs/${encodeURIComponent(id)}`, { method: 'PATCH', body: { active: false } });
export const deleteLob = (id) => request(`/lobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listPeople = () => request('/people');
export const createPerson = (body) => request('/people', { method: 'POST', body });
export const updatePerson = (id, body) => request(`/people/${encodeURIComponent(id)}`, { method: 'PATCH', body });
// Deactivation keeps the record and its links; DELETE removes it only when nothing references it.
export const deactivatePerson = (id) => request(`/people/${encodeURIComponent(id)}`, { method: 'PATCH', body: { active: false } });
export const deletePerson = (id) => request(`/people/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listInitiatives = () => request('/initiatives');
export const listArchivedInitiatives = () => request('/initiatives?archived=1');
export const createInitiative = (body) => request('/initiatives', { method: 'POST', body });
export const updateInitiative = (id, body) => request(`/initiatives/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const archiveInitiative = (id) => request(`/initiatives/${encodeURIComponent(id)}/archive`, { method: 'POST' });
export const restoreInitiative = (id) => request(`/initiatives/${encodeURIComponent(id)}/restore`, { method: 'POST' });
export const deleteInitiative = (id) => request(`/initiatives/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const unlinkInitiativeOpportunity = (initiativeId, opportunityId) =>
  request(`/initiatives/${encodeURIComponent(initiativeId)}/opportunities/${encodeURIComponent(opportunityId)}`, { method: 'DELETE' });
// Creates the opportunity and marks the initiative completed in one server transaction.
export const convertInitiative = (id, body) => request(`/initiatives/${encodeURIComponent(id)}/convert`, { method: 'POST', body });
export const listAgreements = () => request('/agreements');
export const createAgreement = (body) => request('/agreements', { method: 'POST', body });
export const updateAgreement = (id, body) => request(`/agreements/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const deleteAgreement = (id) => request(`/agreements/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listActions = (type, id) => request(`/${type}/${encodeURIComponent(id)}/actions`);
export const createAction = (type, id, body) => request(`/${type}/${encodeURIComponent(id)}/actions`, { method: 'POST', body });
// Dated actions across every record (calendar): { actions: [{ ..., entityType, entityId }] }.
export const listScheduledActions = () => request('/actions');
export const updateAction = (id, body) => request(`/actions/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const deleteAction = (id) => request(`/actions/${encodeURIComponent(id)}`, { method: 'DELETE' });
const MILESTONE_PATHS = { opportunities: 'opportunities', 'delivery-projects': 'delivery-projects' };
const milestonePath = (type) => MILESTONE_PATHS[type] || MILESTONE_PATHS.opportunities;
export const listMilestones = (type, id) => request(`/${milestonePath(type)}/${encodeURIComponent(id)}/milestones`);
export const listAllMilestones = (type = 'opportunities') => request(type === 'delivery-projects' ? '/project-milestones' : '/opportunity-milestones');
export const createMilestone = (type, id, body) => request(`/${milestonePath(type)}/${encodeURIComponent(id)}/milestones`, { method: 'POST', body });
export const updateMilestone = (id, body) => request(`/milestones/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const deleteMilestone = (id) => request(`/milestones/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const createActionComment = (id, body) => request(`/actions/${encodeURIComponent(id)}/comments`, { method: 'POST', body });
// Minimal user directory ({ id, name }) for the "Asignado a" selector.
// Record comments: kind is 'opportunities', 'initiatives' or 'agreements'.
export const listComments = (kind, id) => request(`/${kind}/${encodeURIComponent(id)}/comments`);
export const createComment = (kind, id, body) => request(`/${kind}/${encodeURIComponent(id)}/comments`, { method: 'POST', body: { body } });
export const updateComment = (id, body) => request(`/comments/${encodeURIComponent(id)}`, { method: 'PATCH', body: { body } });
export const deleteComment = (id) => request(`/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const listUsers = () => request('/users');
export const listNotifications = () => request('/notifications');
export const markNotificationRead = (id) => request(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
export const markAllNotificationsRead = () => request('/notifications/read-all', { method: 'POST' });
export const listResources = () => request('/resources');
function normalizedResourceDisplayTitle(value) {
  const title = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value) || !title || /^undefined$/i.test(title) || title.length > 200) {
    throw new ApiError(400, 'invalid_resource', 'Introduce un título válido para mostrar.', 'displayTitle');
  }
  return title;
}
export const uploadResourceDocument = (file, displayTitle) => {
  const title = normalizedResourceDisplayTitle(displayTitle);
  return request('/resources/documents', {
    method: 'POST', rawBody: file,
    headers: { 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(file.name), 'x-resource-title': encodeURIComponent(title) },
  });
};
export const updateResourceDocumentTitle = (id, displayTitle) => request(`/resources/documents/${encodeURIComponent(id)}`, { method: 'PATCH', body: { displayTitle: normalizedResourceDisplayTitle(displayTitle) } });
export const replaceResourceDocument = (id, file, displayTitle) => {
  const titleHeader = displayTitle === undefined ? {} : { 'x-resource-title': encodeURIComponent(normalizedResourceDisplayTitle(displayTitle)) };
  return request(`/resources/documents/${encodeURIComponent(id)}`, {
    method: 'PUT', rawBody: file,
    headers: { 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(file.name), ...titleHeader },
  });
};
export const createResourceLink = (body) => request('/resources/links', { method: 'POST', body });
export const updateResourceLink = (id, body) => request(`/resources/links/${encodeURIComponent(id)}`, { method: 'PATCH', body });
export const deleteResourceDocument = (id) => request(`/resources/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const deleteResourceLink = (id) => request(`/resources/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const updateBuiltinResource = (id, body) => request(`/resources/builtins/${encodeURIComponent(id)}`, {
  method: 'PATCH', body: { ...body, title: normalizedResourceDisplayTitle(body?.title) },
});
export const replaceBuiltinResourceDocument = (id, file, displayTitle) => request(`/resources/builtins/${encodeURIComponent(id)}/content`, {
  method: 'PUT', rawBody: file,
  headers: { 'content-type': 'application/octet-stream', 'x-resource-name': encodeURIComponent(file.name), 'x-resource-title': encodeURIComponent(normalizedResourceDisplayTitle(displayTitle)) },
});
export const deleteBuiltinResource = (id) => request(`/resources/builtins/${encodeURIComponent(id)}`, { method: 'DELETE' });
// "Informes": per-month aggregates of a year, stored monthly snapshots and the live current month.
export const getMonthlyAggregates = (year) => request(`/reports/monthly?year=${encodeURIComponent(year)}`);
export const listMonthlySnapshots = () => request('/reports/monthly-snapshots');
export const getMonthlySnapshot = (period) => request(`/reports/monthly-snapshots/${encodeURIComponent(period)}`);
export const getLiveMonthlyReport = () => request('/reports/monthly-live');
// "People" and "Proyectos": generic CRUD per resource ('talents', 'talent-skills', 'activity-catalog',
// 'assignments', 'training-catalog', 'training-plan', 'performance-reviews', 'projects').
export const listActivityCatalog = () => request('/activity-catalog');
// Manual order of "Listado de personas": the full list of talent ids in display order.
export const reorderTalents = (ids) => request('/talents/reorder', { method: 'POST', body: { ids } });
// What blocks deleting a record: `{ blocked, links: [{ count, label, text }], message }`.
export const getOperationRecordLinks = (resource, id) => request(`/${resource}/${encodeURIComponent(id)}/links`);
export const listOperationRecords = (resource) => request(`/${resource}`);
export const createOperationRecord = (resource, body) => request(`/${resource}`, { method: 'POST', body });
export const updateOperationRecord = (resource, id, body) => request(`/${resource}/${encodeURIComponent(id)}`, { method: 'PATCH', body });
// Talents and catalog courses answer 409 while something still references them.
export const deleteOperationRecord = (resource, id) => request(`/${resource}/${encodeURIComponent(id)}`, { method: 'DELETE' });
