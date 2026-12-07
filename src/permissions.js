// Module-level permissions ("Usuarios y perfiles") shared by the server and the UI.
// A profile stores `{ [moduleId]: { view, edit, delete, export } }`; only the actions a module
// declares are meaningful, and edit/delete/export always imply view.

export const PERMISSION_ACTIONS = Object.freeze(['view', 'edit', 'delete', 'export']);

export const PERMISSION_ACTION_LABELS = Object.freeze({
  view: 'Ver',
  edit: 'Crear/Editar',
  delete: 'Eliminar',
  export: 'Exportar',
});

/**
 * Permission modules, in menu order. `actions` lists the actions that make sense for the module;
 * any other action is never granted. Inicio has no entry: it is always visible.
 */
export const PERMISSION_MODULES = Object.freeze([
  { id: 'opportunities', label: 'Oportunidades', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'initiatives', label: 'Iniciativas (incluye Cross-selling)', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'agreements', label: 'Acuerdos Marco', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'projects', label: 'Proyectos (incluye Asignar NAQ)', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'people', label: 'Personas', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'performance', label: 'Evaluación de desempeño', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'training', label: 'Formación', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'calendar', label: 'Calendario', actions: ['view'] },
  { id: 'reports', label: 'Informes', actions: ['view', 'export'] },
  { id: 'masterData', label: 'Datos Maestros', actions: ['view', 'edit', 'delete'] },
  { id: 'resources', label: 'Recursos', actions: ['view'] },
  { id: 'users', label: 'Usuarios y perfiles', actions: ['view', 'edit', 'delete', 'export'] },
  { id: 'settings', label: 'Configuración', actions: ['view'] },
]);

export const PERMISSION_MODULE_IDS = Object.freeze(PERMISSION_MODULES.map((module) => module.id));

export const DATA_SCOPES = Object.freeze(['global', 'towers', 'team', 'own']);
export const DATA_SCOPE_LABELS = Object.freeze({ global: 'Global', towers: 'sus towers', team: 'su equipo', own: 'propia' });

/** Scope is independent from action grants so legacy permission objects remain compatible. */
export function normalizeScopes(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return Object.fromEntries(PERMISSION_MODULES.map(({ id }) => [id, DATA_SCOPES.includes(source[id]) ? source[id] : 'global']));
}

const MODULES_BY_ID = new Map(PERMISSION_MODULES.map((module) => [module.id, module]));

/** Stable ids of the two system profiles seeded by the database migration. */
export const ADMIN_PROFILE_ID = 'administrator';
export const MEMBER_PROFILE_ID = 'member';
export const ADMIN_PROFILE_NAME = 'Administrador';
export const MEMBER_PROFILE_NAME = 'Miembro';

/** Module that administers users and profiles. */
export const USERS_MODULE = 'users';

export function moduleActions(moduleId) {
  return MODULES_BY_ID.get(moduleId)?.actions || [];
}

export function isModuleAction(moduleId, action) {
  return moduleActions(moduleId).includes(action);
}

/**
 * Canonical permission object: every module present, only its declared actions as booleans, and
 * view switched on whenever edit, delete or export is granted. Unknown modules/actions are dropped,
 * so a malformed or legacy JSON value never grants anything unexpected.
 */
export function normalizePermissions(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const result = {};
  for (const module of PERMISSION_MODULES) {
    const input = source[module.id] && typeof source[module.id] === 'object' ? source[module.id] : {};
    const entry = {};
    for (const action of module.actions) entry[action] = input[action] === true;
    if (module.actions.some((action) => action !== 'view' && entry[action])) entry.view = true;
    result[module.id] = entry;
  }
  return result;
}

/** Every action of every module. Always the effective permissions of the Administrador profile. */
export function fullPermissions() {
  const result = {};
  for (const module of PERMISSION_MODULES) {
    result[module.id] = Object.fromEntries(module.actions.map((action) => [action, true]));
  }
  return result;
}

/** Documented Miembro baseline: commercial/project reads, own people/training records, no exports. */
export function memberPermissions() {
  const result = noPermissions();
  for (const module of PERMISSION_MODULES) {
    if (module.id !== USERS_MODULE) result[module.id].view = true;
  }
  result.training.edit = true;
  result.settings.view = true;
  return result;
}

export function noPermissions() {
  return normalizePermissions({});
}

/** True when `permissions` grants `action` on `moduleId`. */
export function hasPermission(permissions, moduleId, action = 'view') {
  if (!permissions || !isModuleAction(moduleId, action)) return false;
  return permissions[moduleId]?.[action] === true;
}

/** True when any of `moduleIds` grants `action`. */
export function hasAnyPermission(permissions, moduleIds, action = 'view') {
  return (moduleIds || []).some((moduleId) => hasPermission(permissions, moduleId, action));
}

/**
 * Toggles one matrix cell and keeps the implication rules: checking edit/delete/export checks
 * view; unchecking view unchecks everything else of that module.
 */
export function togglePermission(permissions, moduleId, action, checked) {
  const next = normalizePermissions(permissions);
  if (!isModuleAction(moduleId, action)) return next;
  const entry = { ...next[moduleId], [action]: Boolean(checked) };
  if (action === 'view' && !checked) {
    for (const key of Object.keys(entry)) entry[key] = false;
  }
  next[moduleId] = entry;
  return normalizePermissions(next);
}

/** True when `candidate` grants nothing that `reference` grants (no reduction check helper). */
export function grantsAll(candidate, reference) {
  return PERMISSION_MODULES.every((module) => module.actions.every(
    (action) => !hasPermission(reference, module.id, action) || hasPermission(candidate, module.id, action),
  ));
}

/** Number of granted actions, for compact summaries. */
export function countGranted(permissions) {
  const normalized = normalizePermissions(permissions);
  return PERMISSION_MODULES.reduce((total, module) => total + module.actions.filter((action) => normalized[module.id][action]).length, 0);
}

/**
 * Module that gates each page id. `null` means always visible (Inicio). Personas opens when any
 * of its sections (people, training, performance) is visible.
 */
export const PAGE_MODULES = Object.freeze({
  home: null,
  pipeline: ['opportunities'],
  proposals: ['opportunities'],
  initiatives: ['initiatives'],
  crossSelling: ['initiatives'],
  agreements: ['agreements'],
  projects: ['projects'],
  talents: ['people', 'training', 'performance'],
  calendar: ['calendar'],
  analytics: ['reports'],
  masterData: ['masterData'],
  resources: ['resources'],
  users: ['users'],
  settings: ['settings'],
});

/** Internal documents under "Recursos" share its permission. */
export function pageModules(pageId) {
  if (Object.hasOwn(PAGE_MODULES, pageId)) return PAGE_MODULES[pageId];
  if (typeof pageId === 'string' && pageId.startsWith('resource-')) return ['resources'];
  return null;
}

/** True when the page can be shown with these permissions. */
export function canViewPage(permissions, pageId) {
  const modules = pageModules(pageId);
  if (modules === null) return true;
  return hasAnyPermission(permissions, modules, 'view');
}

/** NAV_GROUPS without the items the user cannot view; groups left empty are dropped. */
export function filterNavGroups(groups, permissions) {
  return (groups || [])
    .map((group) => ({ ...group, items: group.items.filter((item) => item.href || canViewPage(permissions, item.id)) }))
    .filter((group) => group.items.length > 0);
}

/** Module of each "Personas" tab. */
export const PEOPLE_TAB_MODULES = Object.freeze({
  talentList: 'people',
  talentSkills: 'people',
  activityCatalog: 'people',
  assignments: 'people',
  vacations: 'people',
  training: 'training',
  performanceReview: 'performance',
});

/** Modules that every "Informes" tab needs (all of them), on top of the reports permission. */
export const REPORT_TAB_MODULES = Object.freeze({
  summary: [],
  monthly: [],
  monthlyReport: [],
  initiatives: ['initiatives'],
  opportunities: ['opportunities'],
  agreements: ['agreements'],
  projects: ['projects'],
  services: ['opportunities', 'projects'],
  people: ['people'],
  training: ['training'],
});

/** Tabs whose module the user can view. */
export function filterTabsByModule(tabs, permissions, moduleOf) {
  return (tabs || []).filter((tab) => {
    const required = moduleOf[tab.id];
    if (required === undefined) return true;
    const list = Array.isArray(required) ? required : [required];
    return list.every((moduleId) => hasPermission(permissions, moduleId, 'view'));
  });
}

/** Record type (entity type or API path segment) → permission module. */
export const RECORD_TYPE_MODULES = Object.freeze({
  opportunity: 'opportunities',
  opportunities: 'opportunities',
  initiative: 'initiatives',
  initiatives: 'initiatives',
  agreement: 'agreements',
  agreements: 'agreements',
  delivery_project: 'projects',
  'delivery-projects': 'projects',
  performance_review: 'performance',
  'performance-reviews': 'performance',
});

export function moduleForRecordType(type) {
  return RECORD_TYPE_MODULES[type] || null;
}
