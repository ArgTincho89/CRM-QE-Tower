import { HttpError } from './http.js';
import { hasPermission, moduleForRecordType } from '../src/permissions.js';
import { assertRecordInAnyScope, assertRecordInScope, effectiveScope } from './dataScope.js';

/**
 * Module-level authorization of every API route ("Usuarios y perfiles").
 *
 * `resolveRouteAccess` maps a method + path to what the caller needs:
 * - `{ public: true }`: no session required (health, version, login, register, logout).
 * - `{ requirements: [] }`: any authenticated, active user (own account, notifications, user
 *   directory for mentions, shared reference catalogs, own comments...).
 * - `{ requirements: [{ modules, action }, ...] }`: every requirement must hold; one requirement
 *   holds when ANY of its modules grants the action.
 *
 * Rules (documented in docs/documento-funcional.md §3.3):
 * - list/get/history/delete-preview → view; create/update/archive/restore/reorder/convert → edit;
 *   delete → delete.
 * - Comments (list, create, edit/delete own) need view of the record's module: commenting is
 *   collaboration, not editing. Notes/actions and milestones are part of the record, so creating,
 *   editing or deleting them needs edit (reading them needs view).
 * - Shared reference catalogs (clients, towers, LoB, responsables, services, fiscal years, user
 *   directory) are readable by any authenticated user because every form uses them as selectors;
 *   changing them needs Datos Maestros.
 */

const OPERATION_RESOURCE_MODULES = {
  talents: { module: 'people', readers: ['people', 'training', 'performance', 'projects'] },
  'activity-catalog': { module: 'people' },
  'talent-skills': { module: 'people' },
  assignments: { module: 'people' },
  'performance-reviews': { module: 'performance' },
  'training-catalog': { module: 'training', readers: ['training', 'people'] },
  'talent-certifications': { module: 'training' },
  'training-strategies': { module: 'training' },
  'training-plan': { module: 'training' },
  projects: { module: 'projects' },
  'delivery-projects': { module: 'projects' },
};

const MASTER_RESOURCES = new Set(['clients', 'towers', 'people', 'services', 'lobs']);

/** Paths that answer without a session. */
const PUBLIC_PATHS = new Set(['/api/health', '/api/version', '/api/auth/login', '/api/auth/register', '/api/auth/logout']);

/** Paths a user who must change their password can still call. */
const PASSWORD_CHANGE_ALLOWED_PATHS = new Set(['/api/me', '/api/me/password', '/api/auth/activity', '/api/auth/logout', '/api/version', '/api/health']);

const AUTHENTICATED = Object.freeze({ requirements: [] });
// Paths that match no route: handleApi lets them through to the router's 404 (every real handler
// still authenticates the caller itself).
const UNKNOWN = Object.freeze({ requirements: [], unknown: true });

function need(modules, action) {
  return { requirements: [{ modules: Array.isArray(modules) ? modules : [modules], action }] };
}

function both(...accesses) {
  return { requirements: accesses.flatMap((access) => access.requirements) };
}

const WRITE_ACTION = { POST: 'edit', PATCH: 'edit', PUT: 'edit', DELETE: 'delete' };

/** Module of a record route segment (`opportunities`, `delivery-projects`, ...). */
function segmentModule(segment) {
  return moduleForRecordType(segment);
}

function crud(module, method, readers = [module]) {
  if (method === 'GET' || method === 'HEAD') return need(readers, 'view');
  return need(module, WRITE_ACTION[method] || 'edit');
}

/** Module of the record that owns a polymorphic child row, or null when the row does not exist. */
function lookupOwnerModule(db, sql, id) {
  const row = db.prepare(sql).get(id);
  return row ? moduleForRecordType(row.entity_type) : null;
}

function decode(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * What `method pathname` requires. Unknown paths only require a session, so the router still
 * answers 404 (never a misleading 403) for them.
 */
export function resolveRouteAccess(db, method, pathname) {
  if (PUBLIC_PATHS.has(pathname)) return { public: true };

  // Own account, notifications, session keep-alive and the minimal user directory (mentions, "Asignado a").
  if (pathname === '/api/me' || pathname === '/api/me/password' || pathname === '/api/auth/activity'
    || pathname === '/api/users' || pathname === '/api/notifications' || pathname === '/api/notifications/read-all'
    || /^\/api\/notifications\/[^/]+\/read$/.test(pathname)) {
    return AUTHENTICATED;
  }

  // Administration of users and profiles.
  if (pathname === '/api/admin/users' || pathname === '/api/admin/profiles'
    || pathname === '/api/admin/scope-options'
    || /^\/api\/admin\/users\/[^/]+(\/(reset-password|export|anonymize))?$/.test(pathname)
    || /^\/api\/admin\/talents\/[^/]+\/anonymize$/.test(pathname)
    || /^\/api\/admin\/profiles\/[^/]+$/.test(pathname)) {
    if (/^\/api\/admin\/users\/[^/]+\/export$/.test(pathname)) return need('users', 'export');
    if (/^\/api\/admin\/(?:users|talents)\/[^/]+\/anonymize$/.test(pathname)) return need('users', 'delete');
    if (method === 'GET') return need('users', 'view');
    if (method === 'DELETE') return need('users', 'delete');
    return need('users', 'edit');
  }

  if (pathname.startsWith('/api/reports/')) return need('reports', 'view');

  // Resources are readable by the module permission; every mutation is additionally restricted
  // to the canonical Administrator profile inside the resource handler.
  if (pathname === '/api/resources' || /^\/api\/resources\/(?:documents|links)(?:\/[^/]+)?$/.test(pathname)
    || /^\/api\/resources\/(?:files|previews)\/[^/]+$/.test(pathname)
    || /^\/api\/resources\/builtins\/[a-zA-Z0-9-]+(?:\/(?:content|preview))?$/.test(pathname)) return need('resources', 'view');

  // Calendar feed of dated actions: filtered per module inside the handler.
  if (pathname === '/api/actions') return AUTHENTICATED;

  if (pathname === '/api/opportunity-milestones') return need('opportunities', 'view');
  if (pathname === '/api/project-milestones') return need('projects', 'view');

  // Shared reference catalogs: readable by everyone, maintained from Datos Maestros.
  if (pathname === '/api/service-years' || /^\/api\/service-years\/[^/]+(\/copy-from\/[^/]+)?$/.test(pathname)) {
    if (method === 'GET') return AUTHENTICATED;
    return need('masterData', method === 'DELETE' ? 'delete' : 'edit');
  }
  const master = /^\/api\/(clients|towers|people|services|lobs)(\/[^/]+)?$/.exec(pathname);
  if (master && MASTER_RESOURCES.has(master[1])) {
    if (method === 'GET') return AUTHENTICATED;
    return need('masterData', method === 'DELETE' ? 'delete' : 'edit');
  }

  // Comments of a record and of a single comment (author-only edits are checked by the handler).
  const recordComments = /^\/api\/(opportunities|initiatives|agreements|delivery-projects)\/[^/]+\/comments$/.exec(pathname);
  if (recordComments) return need(segmentModule(recordComments[1]), 'view');
  const commentItem = /^\/api\/comments\/([^/]+)$/.exec(pathname);
  if (commentItem) {
    const module = lookupOwnerModule(db, 'SELECT entity_type FROM entity_comments WHERE id = ?', decode(commentItem[1]));
    return module ? need(module, 'view') : AUTHENTICATED;
  }

  // Notes and actions ("Notas y acciones") and milestones of a record.
  const recordActions = /^\/api\/(initiatives|opportunities|agreements|delivery-projects|performance-reviews)\/[^/]+\/(actions|milestones)$/.exec(pathname);
  if (recordActions) return need(segmentModule(recordActions[1]), method === 'GET' ? 'view' : 'edit');
  const actionComments = /^\/api\/actions\/([^/]+)\/comments$/.exec(pathname);
  if (actionComments) {
    const module = lookupOwnerModule(db, 'SELECT entity_type FROM record_actions WHERE id = ?', decode(actionComments[1]));
    return module ? need(module, 'view') : AUTHENTICATED;
  }
  const actionItem = /^\/api\/actions\/([^/]+)$/.exec(pathname);
  if (actionItem) {
    const module = lookupOwnerModule(db, 'SELECT entity_type FROM record_actions WHERE id = ?', decode(actionItem[1]));
    return module ? need(module, 'edit') : AUTHENTICATED;
  }
  const milestoneItem = /^\/api\/milestones\/([^/]+)$/.exec(pathname);
  if (milestoneItem) {
    const id = decode(milestoneItem[1]);
    if (db.prepare('SELECT id FROM opportunity_milestones WHERE id = ?').get(id)) return need('opportunities', 'edit');
    if (db.prepare('SELECT id FROM project_milestones WHERE id = ?').get(id)) return need('projects', 'edit');
    return AUTHENTICATED;
  }

  // Record histories.
  const history = /^\/api\/(opportunities|initiatives|agreements|delivery-projects|performance-reviews)\/[^/]+\/events$/.exec(pathname);
  if (history) return need(segmentModule(history[1]), 'view');

  // Opportunities.
  if (pathname === '/api/opportunities' || /^\/api\/opportunities\/[^/]+$/.test(pathname)) return crud('opportunities', method);
  if (/^\/api\/opportunities\/[^/]+\/(archive|restore)$/.test(pathname)) return need('opportunities', 'edit');

  // Initiatives (Cross-selling included). Converting also creates an opportunity.
  if (pathname === '/api/initiatives' || /^\/api\/initiatives\/[^/]+$/.test(pathname)) return crud('initiatives', method);
  if (/^\/api\/initiatives\/[^/]+\/(archive|restore)$/.test(pathname)) return need('initiatives', 'edit');
  if (/^\/api\/initiatives\/[^/]+\/convert$/.test(pathname)) return both(need('initiatives', 'edit'), need('opportunities', 'edit'));
  if (/^\/api\/initiatives\/[^/]+\/opportunities\/[^/]+$/.test(pathname)) return need('initiatives', 'edit');

  // Framework agreements.
  if (pathname === '/api/agreements' || /^\/api\/agreements\/[^/]+$/.test(pathname)) return crud('agreements', method);

  // People, Formación, Evaluación de desempeño and Proyectos resources.
  if (pathname === '/api/talents/reorder') return need('people', 'edit');
  const operation = /^\/api\/([a-z-]+)(?:\/([^/]+)(\/links)?)?$/.exec(pathname);
  if (operation && Object.hasOwn(OPERATION_RESOURCE_MODULES, operation[1])) {
    const { module, readers = [module] } = OPERATION_RESOURCE_MODULES[operation[1]];
    // The delete preview lists links before deleting: a read.
    if (operation[3]) return need(readers, 'view');
    return crud(module, method, readers);
  }

  return UNKNOWN;
}

export function forbiddenError(message = 'No tienes permiso para realizar esta acción.') {
  return new HttpError(403, 'forbidden', message);
}

const ACTION_MESSAGES = {
  view: 'No tienes permiso para consultar este módulo.',
  edit: 'No tienes permiso para crear o modificar registros en este módulo.',
  delete: 'No tienes permiso para eliminar registros en este módulo.',
  export: 'No tienes permiso para exportar datos de este módulo.',
};

/** Throws 403 unless `user.permissions` satisfies every requirement of `access`. */
export function assertAccess(user, access) {
  for (const requirement of access.requirements || []) {
    if (!requirement.modules.some((module) => hasPermission(user.permissions, module, requirement.action))) {
      throw forbiddenError(ACTION_MESSAGES[requirement.action]);
    }
  }
}

/**
 * The single authorization helper for handlers that need a specific module permission beyond the
 * route table: 401 without a valid session, 403 without the permission.
 */
export function requirePermission(user, moduleId, action) {
  assertAccess(user, need(moduleId, action));
  return user;
}

/** 403 for every route except the password change flow while `mustChangePassword` is set. */
export function assertPasswordChangeNotPending(user, pathname) {
  if (!user?.mustChangePassword || PASSWORD_CHANGE_ALLOWED_PATHS.has(pathname)) return;
  throw new HttpError(403, 'password_change_required', 'Debes cambiar tu contraseña antes de continuar.');
}

/** Limited accounts retain authenticated reads and account/session security operations only. */
export function assertLimitedReadOnly(user, method, pathname, query = null) {
  if (!user?.limited) return;
  const allowedSecurityOperations = new Set(['/api/auth/logout', '/api/auth/activity', '/api/me/password']);
  const isExport = /^\/api\/admin\/users\/[^/]+\/export$/.test(pathname)
    || query?.get('export') === '1' || query?.get('download') === '1';
  if (method === 'GET' || method === 'HEAD') {
    if (!isExport) return;
  }
  if (allowedSecurityOperations.has(pathname)) return;
  throw new HttpError(403, 'account_limited', 'Tu cuenta está limitada: puedes consultar información, pero no crear, editar, eliminar ni exportar datos.');
}

/** Record-level guard for nested routes, histories, comments, milestones, and direct-ID mutations. */
export function assertScopedRoute(db, user, pathname, method = 'GET') {
  if (pathname === '/api/training-strategies' || pathname.startsWith('/api/training-strategies/')) {
    if (effectiveScope(user, 'training') !== 'global') {
      throw new HttpError(403, 'scope_unavailable', 'El alcance del perfil no se puede aplicar a las estrategias de formación.');
    }
  }
  const direct = /^\/api\/(opportunities|initiatives|agreements|delivery-projects|performance-reviews|talents|talent-skills|assignments|training-plan|talent-certifications|training-catalog|training-strategies|projects)\/([^/]+)/.exec(pathname);
  if (direct && direct[2] !== 'reorder') {
    const [segment, type] = {
      opportunities: ['opportunities', 'opportunity'], initiatives: ['initiatives', 'initiative'], agreements: ['agreements', 'agreement'],
      'delivery-projects': ['projects', 'delivery_project'], 'performance-reviews': ['performance', 'performance_review'],
      talents: ['people', 'talent'], 'talent-skills': ['people', 'talent_skill'], assignments: ['people', 'assignment'],
      'training-plan': ['training', 'training_plan'], 'talent-certifications': ['training', 'talent_certification'],
      'training-catalog': ['training', 'training_course'], 'training-strategies': ['training', 'training_strategy'], projects: ['projects', 'project'],
    }[direct[1]];
    if (type === 'talent' && (method === 'GET' || method === 'HEAD')) {
      assertRecordInAnyScope(db, user, ['people', 'training', 'performance', 'projects'], type, decode(direct[2]));
    } else if (type) assertRecordInScope(db, user, segment, type, decode(direct[2]));
    if (direct[1] === 'initiatives') {
      const opportunity = /^\/api\/initiatives\/[^/]+\/opportunities\/([^/]+)$/.exec(pathname);
      if (opportunity) assertRecordInScope(db, user, 'opportunities', 'opportunity', decode(opportunity[1]));
    }
    return;
  }
  const action = /^\/api\/actions\/([^/]+)/.exec(pathname);
  if (action) {
    const row = db.prepare('SELECT entity_type, entity_id FROM record_actions WHERE id = ?').get(decode(action[1]));
    if (row) assertRecordInScope(db, user, moduleForRecordType(row.entity_type), row.entity_type, row.entity_id);
  }
  const comment = /^\/api\/comments\/([^/]+)$/.exec(pathname);
  if (comment) {
    const row = db.prepare('SELECT entity_type, entity_id FROM entity_comments WHERE id = ?').get(decode(comment[1]));
    if (row) assertRecordInScope(db, user, moduleForRecordType(row.entity_type), row.entity_type, row.entity_id);
  }
  const milestone = /^\/api\/milestones\/([^/]+)$/.exec(pathname);
  if (milestone) {
    const id = decode(milestone[1]);
    const opportunity = db.prepare('SELECT opportunity_id AS id FROM opportunity_milestones WHERE id = ?').get(id);
    const project = db.prepare('SELECT project_id AS id FROM project_milestones WHERE id = ?').get(id);
    if (opportunity) assertRecordInScope(db, user, 'opportunities', 'opportunity', opportunity.id);
    if (project) assertRecordInScope(db, user, 'projects', 'delivery_project', project.id);
  }
}
