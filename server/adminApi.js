import { randomUUID } from 'node:crypto';
import {
  destroyUserSessions,
  effectivePermissions,
  hashPassword,
  readSessionToken,
  validatePassword,
  verifyPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from './auth.js';
import { withTransaction } from './db.js';
import { HttpError, readJson, sendJson, sendNoContent } from './http.js';
import {
  ADMIN_PROFILE_ID,
  DATA_SCOPES,
  PERMISSION_MODULES,
  USERS_MODULE,
  fullPermissions,
  hasPermission,
  normalizePermissions,
  normalizeScopes,
} from '../src/permissions.js';

/**
 * "Usuarios y perfiles": account lifecycle and access profiles, plus the own password change.
 * Route-level authorization (the `users` module) happens in server/authorization.js; this module
 * adds the lockout protections that depend on the data:
 * - the system "Administrador" profile cannot be deleted, renamed or reduced;
 * - at least one active user with the Administrador profile always exists;
 * - nobody can deactivate themselves or remove their own access to users administration;
 * - only an Administrador can grant, remove or manage the Administrador profile and its users;
 * - a profile with assigned users cannot be deleted.
 * Every change is recorded in `entity_events` (entity types `user` and `profile`) without any
 * password data.
 */

const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const NAME_MAX_LENGTH = 80;
const PROFILE_NAME_MAX_LENGTH = 60;
const PROFILE_DESCRIPTION_MAX_LENGTH = 300;

function validationError(message, field) {
  return new HttpError(400, 'validation_error', message, field);
}

function conflict(code, message) {
  return new HttpError(409, code, message);
}

function isUniqueViolation(error) {
  return error?.errcode === 2067 || /UNIQUE constraint failed/.test(error?.message ?? '');
}

function isTalentLinkConflict(error) {
  return /idx_users_talent_unique|users\.talent_id/.test(error?.message ?? '');
}

function decodeId(rawId) {
  try {
    return decodeURIComponent(rawId);
  } catch {
    throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
  }
}

function rejectMethod(res, ...allowed) {
  res.setHeader('allow', allowed.join(', '));
  throw new HttpError(405, 'method_not_allowed', 'Método no permitido.');
}

function parseUserName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw validationError('El nombre es obligatorio.', 'name');
  if (name.length > NAME_MAX_LENGTH) throw validationError(`El nombre no puede superar los ${NAME_MAX_LENGTH} caracteres.`, 'name');
  return name;
}

function parseUserEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!email) throw validationError('El email es obligatorio.', 'email');
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) throw validationError('El email no tiene un formato válido.', 'email');
  return email;
}

function parseNewPassword(value, field = 'password') {
  if (validatePassword(value)) return value;
  if (typeof value === 'string' && value.length > PASSWORD_MAX_LENGTH) {
    throw validationError(`La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`, field);
  }
  throw validationError(`La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`, field);
}

function parseActive(value) {
  if (typeof value !== 'boolean') throw validationError('El estado debe ser activo o inactivo.', 'active');
  return value;
}

function parseLimited(value) {
  if (typeof value !== 'boolean') throw validationError('El estado limitado debe ser verdadero o falso.', 'limited');
  return value;
}

function parseProfileName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw validationError('El nombre del perfil es obligatorio.', 'name');
  if (name.length > PROFILE_NAME_MAX_LENGTH) throw validationError(`El nombre del perfil no puede superar los ${PROFILE_NAME_MAX_LENGTH} caracteres.`, 'name');
  return name;
}

function parseProfileDescription(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw validationError('La descripción debe ser texto.', 'description');
  const description = value.trim();
  if (description.length > PROFILE_DESCRIPTION_MAX_LENGTH) {
    throw validationError(`La descripción no puede superar los ${PROFILE_DESCRIPTION_MAX_LENGTH} caracteres.`, 'description');
  }
  return description;
}

function parsePermissions(value) {
  if (value === undefined || value === null) return normalizePermissions({});
  if (typeof value !== 'object' || Array.isArray(value)) throw validationError('Los permisos no tienen un formato válido.', 'permissions');
  return normalizePermissions(value);
}

function parseScopes(value, base = {}) {
  if (value === undefined || value === null) return normalizeScopes(base);
  if (typeof value !== 'object' || Array.isArray(value)) throw validationError('Los alcances no tienen un formato válido.', 'scopes');
  const knownModules = new Set(PERMISSION_MODULES.map((module) => module.id));
  for (const [moduleId, scope] of Object.entries(value)) {
    if (!knownModules.has(moduleId) || !DATA_SCOPES.includes(scope)) throw validationError('Algún alcance seleccionado no es válido.', 'scopes');
  }
  return normalizeScopes({ ...base, ...value });
}

function safeJson(value) {
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function parseIdList(db, value, table, field) {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !id) || new Set(value).size !== value.length) {
    throw validationError('La selección de registros no es válida.', field);
  }
  const find = db.prepare(`SELECT id FROM ${table} WHERE id = ?`);
  if (value.some((id) => !find.get(id))) throw validationError('Alguno de los registros seleccionados ya no existe.', field);
  return value;
}

function roleForProfile(profileId) {
  return profileId === ADMIN_PROFILE_ID ? 'admin' : 'member';
}

function isAdministrator(user) {
  return user?.profileId === ADMIN_PROFILE_ID;
}

function appendEvent(db, { type, id, user, action, detail = {}, now }) {
  db.prepare('INSERT INTO entity_events (entity_type, entity_id, user_id, user_name, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(type, id, user?.id ?? null, user?.name ?? 'Sistema', action, JSON.stringify(detail), now);
}

// ---------------------------------------------------------------------------
// Profiles
// ---------------------------------------------------------------------------

function getProfileRow(db, id) {
  return db.prepare('SELECT * FROM profiles WHERE id = ?').get(id);
}

function requireProfile(db, id, field = 'profileId') {
  const row = typeof id === 'string' && id ? getProfileRow(db, id) : null;
  if (!row) throw validationError('El perfil seleccionado no existe.', field);
  return row;
}

function profileUserCounts(db) {
  const counts = new Map();
  for (const row of db.prepare('SELECT profile_id, COUNT(*) AS total, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active FROM users GROUP BY profile_id').all()) {
    counts.set(row.profile_id, { total: Number(row.total), active: Number(row.active || 0) });
  }
  return counts;
}

function mapProfile(row, counts = new Map()) {
  const count = counts.get(row.id) || { total: 0, active: 0 };
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    isSystem: Number(row.is_system) === 1,
    // The Administrador profile is protected: its permissions are always complete.
    locked: row.id === ADMIN_PROFILE_ID,
    permissions: effectivePermissions(row.id, row.permissions),
    scopes: normalizeScopes(safeJson(row.scopes)),
    userCount: count.total,
    activeUserCount: count.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** "module.action" keys granted by `permissions`, for audit diffs. */
function grantedKeys(permissions) {
  const keys = [];
  for (const module of PERMISSION_MODULES) {
    for (const action of module.actions) if (hasPermission(permissions, module.id, action)) keys.push(`${module.id}.${action}`);
  }
  return keys;
}

function permissionDiff(before, after) {
  const from = new Set(grantedKeys(before));
  const to = new Set(grantedKeys(after));
  return { added: [...to].filter((key) => !from.has(key)), removed: [...from].filter((key) => !to.has(key)) };
}

function canAdministerUsers(permissions) {
  return hasPermission(permissions, USERS_MODULE, 'view') && hasPermission(permissions, USERS_MODULE, 'edit');
}

function listProfiles(ctx, res) {
  const counts = profileUserCounts(ctx.db);
  const rows = ctx.db.prepare('SELECT * FROM profiles ORDER BY is_system DESC, name COLLATE NOCASE, id').all();
  sendJson(res, 200, { profiles: rows.map((row) => mapProfile(row, counts)) });
}

async function createProfile(ctx, req, res, actor) {
  const body = await readJson(req);
  const name = parseProfileName(body.name);
  const description = parseProfileDescription(body.description);
  const permissions = parsePermissions(body.permissions);
  const scopes = parseScopes(body.scopes);
  const id = randomUUID();
  const now = ctx.now().toISOString();
  try {
    withTransaction(ctx.db, () => {
      ctx.db.prepare('INSERT INTO profiles (id, name, description, is_system, permissions, scopes, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)')
        .run(id, name, description, JSON.stringify(permissions), JSON.stringify(scopes), now, now);
      appendEvent(ctx.db, { type: 'profile', id, user: actor, action: 'created', detail: { name, description, permissions: grantedKeys(permissions), scopes }, now });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('profile_name_taken', `Ya existe un perfil llamado «${name}».`);
    throw error;
  }
  sendJson(res, 201, { profile: mapProfile(getProfileRow(ctx.db, id), profileUserCounts(ctx.db)) });
}

async function updateProfile(ctx, req, res, actor, id) {
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  let profile;
  try {
    profile = withTransaction(ctx.db, () => {
      const existing = getProfileRow(ctx.db, id);
      if (!existing) throw new HttpError(404, 'not_found', 'El perfil no existe.');
      const isSystem = Number(existing.is_system) === 1;
      const isAdminProfile = existing.id === ADMIN_PROFILE_ID;
      if (isAdminProfile && !isAdministrator(actor)) {
        throw new HttpError(403, 'forbidden', 'Solo un Administrador puede modificar el perfil Administrador.');
      }
      const currentPermissions = effectivePermissions(existing.id, existing.permissions);
      const currentScopes = normalizeScopes(safeJson(existing.scopes));
      const name = Object.hasOwn(body, 'name') ? parseProfileName(body.name) : existing.name;
      const description = Object.hasOwn(body, 'description') ? parseProfileDescription(body.description) : existing.description;
      const permissions = Object.hasOwn(body, 'permissions') ? parsePermissions(body.permissions) : currentPermissions;
      const scopes = Object.hasOwn(body, 'scopes') ? parseScopes(body.scopes, currentScopes) : currentScopes;
      if (isSystem && name !== existing.name) {
        throw conflict('system_profile_protected', `El perfil de sistema «${existing.name}» no se puede renombrar.`);
      }
      if (isAdminProfile && JSON.stringify(permissions) !== JSON.stringify(fullPermissions())) {
        throw conflict('system_profile_protected', 'Los permisos del perfil Administrador no se pueden reducir.');
      }
      // The editor must keep access to users administration through their own profile.
      if (existing.id === actor.profileId && canAdministerUsers(currentPermissions) && !canAdministerUsers(permissions)) {
        throw conflict('cannot_remove_own_access', 'No puedes quitar a tu propio perfil el acceso a Usuarios y perfiles.');
      }
      const changes = {};
      if (name !== existing.name) changes.name = { from: existing.name, to: name };
      if (description !== existing.description) changes.description = { from: existing.description, to: description };
      const diff = permissionDiff(currentPermissions, permissions);
      const permissionsChanged = diff.added.length > 0 || diff.removed.length > 0;
      const scopesChanged = JSON.stringify(scopes) !== JSON.stringify(currentScopes);
      if (Object.keys(changes).length > 0 || permissionsChanged || scopesChanged) {
        ctx.db.prepare('UPDATE profiles SET name = ?, description = ?, permissions = ?, scopes = ?, updated_at = ? WHERE id = ?')
          .run(name, description, JSON.stringify(isAdminProfile ? fullPermissions() : permissions), JSON.stringify(isAdminProfile ? normalizeScopes({}) : scopes), now, id);
        appendEvent(ctx.db, { type: 'profile', id, user: actor, action: 'updated', detail: { changes, ...(permissionsChanged ? { permissions: diff } : {}), ...(scopesChanged ? { scopes: { from: currentScopes, to: scopes } } : {}) }, now });
      }
      return mapProfile(getProfileRow(ctx.db, id), profileUserCounts(ctx.db));
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('profile_name_taken', 'Ya existe un perfil con ese nombre.');
    throw error;
  }
  sendJson(res, 200, { profile });
}

function deleteProfile(ctx, res, actor, id) {
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    const existing = getProfileRow(ctx.db, id);
    if (!existing) throw new HttpError(404, 'not_found', 'El perfil no existe.');
    if (Number(existing.is_system) === 1) {
      throw conflict('system_profile_protected', `El perfil de sistema «${existing.name}» no se puede eliminar.`);
    }
    const assigned = Number(ctx.db.prepare('SELECT COUNT(*) AS count FROM users WHERE profile_id = ?').get(id).count);
    if (assigned > 0) {
      throw conflict('profile_in_use', `No se puede eliminar el perfil «${existing.name}»: tiene ${assigned} ${assigned === 1 ? 'usuario asignado' : 'usuarios asignados'}.`);
    }
    appendEvent(ctx.db, { type: 'profile', id, user: actor, action: 'deleted', detail: { name: existing.name }, now });
    ctx.db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
  });
  sendJson(res, 200, { deleted: true });
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

const USER_SELECT = `SELECT u.id, u.name, u.email, u.role, u.profile_id, u.active, u.must_change_password, u.created_at,
    u.updated_at, u.last_login_at, u.limited, u.talent_id, p.name AS profile_name,
    (SELECT MAX(s.last_activity_at) FROM sessions s WHERE s.user_id = u.id) AS last_session_activity
  FROM users u LEFT JOIN profiles p ON p.id = u.profile_id`;

function mapAdminUser(row) {
  const lastAccess = [row.last_login_at, row.last_session_activity].filter(Boolean).sort().at(-1) || '';
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    profileId: row.profile_id || '',
    profileName: row.profile_name || '',
    active: Number(row.active) === 1,
    limited: Number(row.limited) === 1,
    talentId: row.talent_id || '',
    mustChangePassword: Number(row.must_change_password) === 1,
    lastAccessAt: lastAccess,
    createdAt: row.created_at,
  };
}

function getAdminUser(db, id) {
  return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id);
}

function userScopeAssignments(db, id) {
  return {
    towerIds: db.prepare('SELECT tower_id FROM user_scope_towers WHERE user_id = ? ORDER BY tower_id').all(id).map((row) => row.tower_id),
    lobIds: db.prepare('SELECT lob_id FROM user_scope_lobs WHERE user_id = ? ORDER BY lob_id').all(id).map((row) => row.lob_id),
    teamMemberIds: db.prepare('SELECT member_user_id FROM user_team_members WHERE manager_user_id = ? ORDER BY member_user_id').all(id).map((row) => row.member_user_id),
  };
}

function mapAssignedUser(db, row) {
  return { ...mapAdminUser(row), scopeAssignments: userScopeAssignments(db, row.id) };
}

function parseTalentAssignment(db, value, userId = null) {
  if (value === undefined) return null;
  if (value === '' || value === null) return '';
  if (typeof value !== 'string' || !db.prepare('SELECT id FROM talents WHERE id = ?').get(value)) {
    throw validationError('La persona seleccionada no existe.', 'talentId');
  }
  const linked = db.prepare('SELECT id FROM users WHERE talent_id = ? AND id <> ?').get(value, userId || '');
  if (linked) throw conflict('talent_already_linked', 'Esta persona ya está vinculada a otra cuenta.');
  return value;
}

function replaceUserScopeAssignments(db, userId, assignments) {
  for (const [key, table, column] of [['towerIds', 'user_scope_towers', 'tower_id'], ['lobIds', 'user_scope_lobs', 'lob_id']]) {
    if (assignments[key] === null) continue;
    db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
    const insert = db.prepare(`INSERT INTO ${table} (user_id, ${column}) VALUES (?, ?)`);
    for (const id of assignments[key]) insert.run(userId, id);
  }
  if (assignments.teamMemberIds !== null) {
    if (assignments.teamMemberIds.includes(userId)) throw validationError('Una cuenta no puede asignarse a su propio equipo.', 'teamMemberIds');
    const otherManager = db.prepare('SELECT manager_user_id FROM user_team_members WHERE member_user_id = ? AND manager_user_id <> ?');
    if (assignments.teamMemberIds.some((memberId) => otherManager.get(memberId, userId))) {
      throw conflict('team_member_already_assigned', 'Cada usuario solo puede pertenecer al equipo de una persona responsable.');
    }
    const parentOf = db.prepare('SELECT manager_user_id FROM user_team_members WHERE member_user_id = ? AND manager_user_id <> ?');
    for (const memberId of assignments.teamMemberIds) {
      const visited = new Set();
      let cursor = memberId;
      while (cursor && !visited.has(cursor)) {
        if (cursor === userId) throw validationError('La asignación crearía una relación circular de equipos.', 'teamMemberIds');
        visited.add(cursor);
        cursor = parentOf.get(cursor, userId)?.manager_user_id || '';
      }
    }
    db.prepare('DELETE FROM user_team_members WHERE manager_user_id = ?').run(userId);
    const insert = db.prepare('INSERT INTO user_team_members (manager_user_id, member_user_id) VALUES (?, ?)');
    for (const id of assignments.teamMemberIds) insert.run(userId, id);
  }
}

function countActiveAdministrators(db, { excludingUserId = null } = {}) {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM users WHERE profile_id = ? AND active = 1 AND id <> ?')
    .get(ADMIN_PROFILE_ID, excludingUserId ?? '').count);
}

function countWritableAdministrators(db, { excludingUserId = null } = {}) {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM users WHERE profile_id = ? AND active = 1 AND limited = 0 AND id <> ?')
    .get(ADMIN_PROFILE_ID, excludingUserId ?? '').count);
}

function assertCanManageAdministrators(actor, message) {
  if (!isAdministrator(actor)) throw new HttpError(403, 'forbidden', message);
}

function listUsers(ctx, res) {
  const rows = ctx.db.prepare(`${USER_SELECT} ORDER BY u.name COLLATE NOCASE, u.id`).all();
  sendJson(res, 200, { users: rows.map((row) => mapAssignedUser(ctx.db, row)) });
}

function listScopeOptions(ctx, res) {
  sendJson(res, 200, {
    talents: ctx.db.prepare('SELECT id, name FROM talents ORDER BY name COLLATE NOCASE').all(),
    towers: ctx.db.prepare('SELECT id, name, status FROM towers ORDER BY name COLLATE NOCASE').all(),
    lobs: ctx.db.prepare('SELECT id, name, status FROM lobs ORDER BY name COLLATE NOCASE').all(),
    users: ctx.db.prepare('SELECT id, name, email, active FROM users ORDER BY name COLLATE NOCASE').all(),
  });
}

function exportUserData(ctx, res, actor, id) {
  const row = getAdminUser(ctx.db, id);
  if (!row) throw new HttpError(404, 'not_found', 'El usuario no existe.');
  const talent = row.talent_id ? ctx.db.prepare('SELECT id, name, first_name, last_name, second_last_name, location, category, profile, role FROM talents WHERE id = ?').get(row.talent_id) : null;
  const payload = {
    exportedAt: ctx.now().toISOString(),
    account: { id: row.id, name: row.name, email: row.email, profile: row.profile_name || '', active: Number(row.active) === 1, limited: Number(row.limited) === 1, createdAt: row.created_at, lastAccessAt: row.last_login_at || '' },
    linkedPerson: talent,
    auditEvents: ctx.db.prepare("SELECT action, detail, created_at FROM entity_events WHERE entity_type = 'user' AND entity_id = ? ORDER BY id").all(id).map((event) => ({ action: event.action, detail: safeJson(event.detail), createdAt: event.created_at })),
  };
  appendEvent(ctx.db, { type: 'user', id, user: actor, action: 'data_exported', detail: { fields: ['account', 'linkedPerson', 'auditEvents'] }, now: ctx.now().toISOString() });
  sendJson(res, 200, payload);
}

function replaceIdentityText(value, identities) {
  if (typeof value !== 'string') return value;
  let result = value;
  for (const identity of [...identities].sort((a, b) => b.length - a.length)) {
    if (!identity) continue;
    const escaped = identity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    result = result.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'giu'), '$1[Anonimizado]');
  }
  return result;
}

function replaceIdentityValue(value, identities) {
  if (typeof value === 'string') return replaceIdentityText(value, identities);
  if (Array.isArray(value)) return value.map((item) => replaceIdentityValue(item, identities));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceIdentityValue(item, identities)]));
}

function collectIdentityFields(value, identities, identityField = false) {
  if (typeof value === 'string') {
    if (identityField && value) identities.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectIdentityFields(item, identities, identityField);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    collectIdentityFields(item, identities, identityField
      || /(?:^|_)(?:name|email)$/i.test(key)
      || /^(?:full|display)Name$/i.test(key));
  }
}

function historicalIdentities(db, userId, talentId) {
  const identities = new Set();
  const auditRows = db.prepare(`SELECT detail FROM entity_events WHERE (? <> '' AND user_id = ?)
    OR (? <> '' AND entity_type = 'user' AND entity_id = ?)
    OR (? <> '' AND entity_type = 'talent' AND entity_id = ?)`).all(userId || '', userId || '', userId || '', userId || '', talentId || '', talentId || '');
  for (const row of auditRows) {
    try { collectIdentityFields(JSON.parse(row.detail || '{}'), identities); } catch { /* malformed legacy event */ }
  }
  if (userId) {
    for (const [table, ownerColumn, nameColumn] of [
      ['entity_events', 'user_id', 'user_name'], ['card_events', 'user_id', 'user_name'],
      ['record_actions', 'user_id', 'user_name'], ['record_action_comments', 'user_id', 'user_name'],
      ['entity_comments', 'user_id', 'user_name'], ['workspace_links', 'created_by_id', 'created_by_name'],
      ['notifications', 'actor_user_id', 'actor_name'],
    ]) {
      for (const row of db.prepare(`SELECT ${nameColumn} AS name FROM ${table} WHERE ${ownerColumn} = ?`).all(userId)) {
        if (row.name) identities.add(row.name);
      }
    }
  }
  return identities;
}

function identityVariants(account, talent, identities) {
  for (const value of [account?.name, account?.email, talent?.name]) {
    if (value) identities.add(value);
  }
  const names = [talent?.first_name, talent?.last_name, talent?.second_last_name].filter(Boolean);
  if (names.length > 1) {
    const orders = [names];
    if (talent?.first_name && talent?.last_name && talent?.second_last_name) {
      orders.push([talent.first_name, talent.second_last_name, talent.last_name]);
    }
    for (const order of orders) {
      for (const separator of [' ', '-', ', ']) identities.add(order.join(separator));
    }
  }
  return [...identities].filter(Boolean).sort((a, b) => b.length - a.length);
}

function scrubTextRows(db, table, ownerColumn, ownerId, columns, identities, userId = null) {
  if (!ownerId) return;
  const rows = db.prepare(`SELECT rowid AS _rowid, ${ownerColumn}, ${columns.join(', ')} FROM ${table} WHERE ${ownerColumn} = ?`).all(ownerId);
  for (const row of rows) {
    const updates = {};
    for (const column of columns) {
      const before = row[column];
      if (typeof before !== 'string') continue;
      let after = before;
      if (column === 'detail') {
        try { after = JSON.stringify(replaceIdentityValue(JSON.parse(before || '{}'), identities)); }
        catch { after = replaceIdentityText(before, identities); }
      } else if (column === 'mentions' && userId) {
        try {
          const mentions = JSON.parse(before);
          after = Array.isArray(mentions) ? JSON.stringify(mentions.filter((id) => id !== userId)) : replaceIdentityText(before, identities);
        } catch { after = replaceIdentityText(before, identities); }
      } else {
        after = replaceIdentityText(before, identities);
      }
      if (column.endsWith('_name') && userId && row[ownerColumn] === userId) after = 'Usuario anonimizado';
      if (after !== before) updates[column] = after;
    }
    const changed = Object.keys(updates);
    if (changed.length) {
      db.prepare(`UPDATE ${table} SET ${changed.map((column) => `${column} = ?`).join(', ')} WHERE rowid = ?`)
        .run(...changed.map((column) => updates[column]), row._rowid);
    }
  }
}

/** Redacts identifying snapshots globally while preserving rows and stable foreign keys. */
function scrubIdentitySnapshots(db, userId, identities) {
  const snapshots = [
    ['entity_events', 'user_id', ['user_name', 'detail']],
    ['card_events', 'user_id', ['user_name', 'detail']],
    ['record_actions', 'user_id', ['user_name', 'text']],
    ['record_action_comments', 'user_id', ['user_name', 'text']],
    ['entity_comments', 'user_id', ['user_name', 'body', 'mentions']],
    ['workspace_links', 'created_by_id', ['created_by_name', 'title']],
    ['notifications', 'actor_user_id', ['actor_name', 'entity_title', 'message']],
  ];
  for (const [table, ownerColumn, columns] of snapshots) {
    const rows = db.prepare(`SELECT rowid AS _rowid, ${ownerColumn}, ${columns.join(', ')} FROM ${table}`).all();
    for (const row of rows) {
      const updates = {};
      for (const column of columns) {
        const before = row[column];
        if (typeof before !== 'string') continue;
        let after = before;
        if (column === 'detail') {
          try { after = JSON.stringify(replaceIdentityValue(JSON.parse(before || '{}'), identities)); }
          catch { after = replaceIdentityText(before, identities); }
        } else if (column === 'mentions' && userId) {
          try {
            const mentions = JSON.parse(before);
            after = Array.isArray(mentions) ? JSON.stringify(mentions.filter((id) => id !== userId)) : replaceIdentityText(before, identities);
          } catch { after = replaceIdentityText(before, identities); }
        } else {
          after = replaceIdentityText(before, identities);
        }
        if (column.endsWith('_name') && userId && row[ownerColumn] === userId) after = 'Usuario anonimizado';
        if (after !== before) updates[column] = after;
      }
      const changed = Object.keys(updates);
      if (changed.length) {
        db.prepare(`UPDATE ${table} SET ${changed.map((column) => `${column} = ?`).join(', ')} WHERE rowid = ?`)
          .run(...changed.map((column) => updates[column]), row._rowid);
      }
    }
  }
}

function scrubTalentRecords(db, talentId, identities) {
  for (const [table, columns] of [
    ['talent_skills', ['certificate', 'comment', 'career_level']],
    ['training_plan', ['task', 'course_name', 'family', 'status', 'evidence', 'next_step']],
    ['talent_certifications', ['notes']],
    ['performance_reviews', ['objective', 'link_title', 'link_url', 'notes', 'result_comment']],
    ['delivery_projects', ['name', 'description']],
  ]) {
    scrubTextRows(db, table, 'talent_id', talentId, columns, identities);
  }
}

function hasAnonymizationEvent(db, type, id) {
  return Boolean(db.prepare("SELECT 1 FROM entity_events WHERE entity_type = ? AND entity_id = ? AND action = 'anonymized' LIMIT 1").get(type, id));
}

function anonymizeTalentInTransaction(db, talent, identities, now) {
  if (!talent) return;
  const alreadyAnonymized = hasAnonymizationEvent(db, 'talent', talent.id);
  scrubTalentRecords(db, talent.id, identities);
  if (!alreadyAnonymized) {
    db.prepare(`UPDATE talents SET name = ?, first_name = '', last_name = '', second_last_name = '', location = '',
      category = '', profile = '', level_category = '', role = '', updated_at = ? WHERE id = ?`)
      .run(`Persona anonimizada ${randomUUID()}`, now, talent.id);
  }
}

function assertAdminActor(db, actor) {
  const actorRow = db.prepare('SELECT profile_id, active, limited FROM users WHERE id = ?').get(actor.id);
  if (actorRow?.profile_id !== ADMIN_PROFILE_ID || Number(actorRow.active) !== 1 || Number(actorRow.limited) === 1) {
    throw new HttpError(403, 'forbidden', 'Solo un Administrador activo y sin limitar puede anonimizar datos.');
  }
}

async function anonymizeUser(ctx, res, actor, id) {
  const passwordHash = await hashPassword(randomUUID());
  const now = ctx.now().toISOString();
  const anonymizedEmail = `anon-${randomUUID()}@anonymized.invalid`;
  let alreadyAnonymized = false;
  withTransaction(ctx.db, () => {
    assertAdminActor(ctx.db, actor);
    const existing = getAdminUser(ctx.db, id);
    if (!existing) throw new HttpError(404, 'not_found', 'El usuario no existe.');
    if (existing.id === actor.id) throw conflict('cannot_anonymize_self', 'No puedes anonimizar tu propia cuenta.');
    alreadyAnonymized = hasAnonymizationEvent(ctx.db, 'user', id);
    const isActive = Number(existing.active) === 1;
    const isAdmin = existing.profile_id === ADMIN_PROFILE_ID;
    if (isAdmin && isActive) {
      if (countActiveAdministrators(ctx.db, { excludingUserId: id }) === 0) {
        throw conflict('last_administrator', 'Debe existir al menos un Administrador activo.');
      }
      if (countWritableAdministrators(ctx.db, { excludingUserId: id }) === 0) {
        throw conflict('last_writable_administrator', 'Debe existir al menos un Administrador activo y sin limitar.');
      }
    }

    const talent = existing.talent_id
      ? ctx.db.prepare('SELECT id, name, first_name, last_name, second_last_name FROM talents WHERE id = ?').get(existing.talent_id)
      : null;
    const identities = identityVariants(existing, talent, historicalIdentities(ctx.db, id, talent?.id));
    scrubIdentitySnapshots(ctx.db, id, identities);
    anonymizeTalentInTransaction(ctx.db, talent, identities, now);
    if (!alreadyAnonymized) {
      ctx.db.prepare(`UPDATE users SET name = 'Usuario anonimizado', email = ?, password_hash = ?, active = 0,
        limited = 1, must_change_password = 1, last_login_at = '', updated_at = ? WHERE id = ?`)
        .run(anonymizedEmail, passwordHash, now, id);
    } else {
      ctx.db.prepare("UPDATE users SET active = 0, limited = 1, must_change_password = 1, last_login_at = '', updated_at = ? WHERE id = ?")
        .run(now, id);
    }
    destroyUserSessions(ctx.db, id);
    ctx.db.prepare('DELETE FROM user_scope_towers WHERE user_id = ?').run(id);
    ctx.db.prepare('DELETE FROM user_scope_lobs WHERE user_id = ?').run(id);
    ctx.db.prepare('DELETE FROM user_team_members WHERE manager_user_id = ? OR member_user_id = ?').run(id, id);
    if (!alreadyAnonymized) appendEvent(ctx.db, { type: 'user', id, user: actor, action: 'anonymized', detail: { anonymized: true }, now });
    if (talent && !hasAnonymizationEvent(ctx.db, 'talent', talent.id)) {
      appendEvent(ctx.db, { type: 'talent', id: talent.id, user: actor, action: 'anonymized', detail: { anonymized: true }, now });
    }
  });
  sendJson(res, 200, { anonymized: true, alreadyAnonymized, id });
}

async function anonymizeTalent(ctx, res, actor, id) {
  const passwordHash = await hashPassword(randomUUID());
  const now = ctx.now().toISOString();
  let alreadyAnonymized = false;
  withTransaction(ctx.db, () => {
    assertAdminActor(ctx.db, actor);
    const talent = ctx.db.prepare('SELECT id, name, first_name, last_name, second_last_name FROM talents WHERE id = ?').get(id);
    if (!talent) throw new HttpError(404, 'not_found', 'El talento no existe.');
    alreadyAnonymized = hasAnonymizationEvent(ctx.db, 'talent', id);
    const linkedUser = ctx.db.prepare('SELECT id, name, email, profile_id, active FROM users WHERE talent_id = ?').get(id);
    if (linkedUser?.id === actor.id) throw conflict('cannot_anonymize_self', 'No puedes anonimizar tu propia cuenta.');
    if (linkedUser?.profile_id === ADMIN_PROFILE_ID && Number(linkedUser.active) === 1) {
      if (countActiveAdministrators(ctx.db, { excludingUserId: linkedUser.id }) === 0) {
        throw conflict('last_administrator', 'Debe existir al menos un Administrador activo.');
      }
      if (countWritableAdministrators(ctx.db, { excludingUserId: linkedUser.id }) === 0) {
        throw conflict('last_writable_administrator', 'Debe existir al menos un Administrador activo y sin limitar.');
      }
    }
    const identities = identityVariants(linkedUser, talent, historicalIdentities(ctx.db, linkedUser?.id, id));
    scrubIdentitySnapshots(ctx.db, linkedUser?.id || null, identities);
    anonymizeTalentInTransaction(ctx.db, talent, identities, now);
    if (linkedUser) {
      const userAlreadyAnonymized = hasAnonymizationEvent(ctx.db, 'user', linkedUser.id);
      if (!userAlreadyAnonymized) {
        const anonymizedEmail = `anon-${randomUUID()}@anonymized.invalid`;
        ctx.db.prepare(`UPDATE users SET name = 'Usuario anonimizado', email = ?, password_hash = ?, active = 0, limited = 1,
          must_change_password = 1, last_login_at = '', updated_at = ? WHERE id = ?`).run(anonymizedEmail, passwordHash, now, linkedUser.id);
      } else {
        ctx.db.prepare("UPDATE users SET active = 0, limited = 1, must_change_password = 1, last_login_at = '', updated_at = ? WHERE id = ?")
          .run(now, linkedUser.id);
      }
      destroyUserSessions(ctx.db, linkedUser.id);
      ctx.db.prepare('DELETE FROM user_scope_towers WHERE user_id = ?').run(linkedUser.id);
      ctx.db.prepare('DELETE FROM user_scope_lobs WHERE user_id = ?').run(linkedUser.id);
      ctx.db.prepare('DELETE FROM user_team_members WHERE manager_user_id = ? OR member_user_id = ?').run(linkedUser.id, linkedUser.id);
      if (!userAlreadyAnonymized) appendEvent(ctx.db, { type: 'user', id: linkedUser.id, user: actor, action: 'anonymized', detail: { anonymized: true }, now });
    }
    if (!alreadyAnonymized) appendEvent(ctx.db, { type: 'talent', id, user: actor, action: 'anonymized', detail: { anonymized: true }, now });
  });
  sendJson(res, 200, { anonymized: true, alreadyAnonymized, id });
}

async function createUser(ctx, req, res, actor) {
  const body = await readJson(req);
  const name = parseUserName(body.name);
  const email = parseUserEmail(body.email);
  const profile = requireProfile(ctx.db, body.profileId);
  const password = parseNewPassword(body.password);
  const talentId = parseTalentAssignment(ctx.db, body.talentId);
  const assignments = {
    towerIds: parseIdList(ctx.db, body.towerIds, 'towers', 'towerIds') ?? [],
    lobIds: parseIdList(ctx.db, body.lobIds, 'lobs', 'lobIds') ?? [],
    teamMemberIds: parseIdList(ctx.db, body.teamMemberIds, 'users', 'teamMemberIds') ?? [],
  };
  if (profile.id === ADMIN_PROFILE_ID) {
    assertCanManageAdministrators(actor, 'Solo un Administrador puede asignar el perfil Administrador.');
  }
  const passwordHash = await hashPassword(password);
  const id = randomUUID();
  const now = ctx.now().toISOString();
  try {
    withTransaction(ctx.db, () => {
      ctx.db.prepare(`INSERT INTO users (id, email, name, password_hash, role, created_at, profile_id, active, limited, must_change_password, updated_at, talent_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?, ?)`).run(id, email, name, passwordHash, roleForProfile(profile.id), now, profile.id, now, talentId || null);
      replaceUserScopeAssignments(ctx.db, id, assignments);
      appendEvent(ctx.db, { type: 'user', id, user: actor, action: 'created', detail: { name, email, profile: profile.name, active: true, ...(talentId ? { talentId } : {}), scopeAssignments: assignments }, now });
    });
  } catch (error) {
    if (isTalentLinkConflict(error)) throw conflict('talent_already_linked', 'Esta persona ya está vinculada a otra cuenta.');
    if (isUniqueViolation(error)) throw conflict('email_taken', 'Ya existe una cuenta con ese email.');
    throw error;
  }
  sendJson(res, 201, { user: mapAssignedUser(ctx.db, getAdminUser(ctx.db, id)) });
}

async function updateUser(ctx, req, res, actor, id) {
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  let user;
  try {
    user = withTransaction(ctx.db, () => {
      const existing = getAdminUser(ctx.db, id);
      if (!existing) throw new HttpError(404, 'not_found', 'El usuario no existe.');
      const name = Object.hasOwn(body, 'name') ? parseUserName(body.name) : existing.name;
      const email = Object.hasOwn(body, 'email') ? parseUserEmail(body.email) : existing.email;
      const profile = Object.hasOwn(body, 'profileId') ? requireProfile(ctx.db, body.profileId) : getProfileRow(ctx.db, existing.profile_id);
      const profileId = profile?.id ?? existing.profile_id;
      const active = Object.hasOwn(body, 'active') ? parseActive(body.active) : Number(existing.active) === 1;
      const wasActive = Number(existing.active) === 1;
      const limited = Object.hasOwn(body, 'limited') ? parseLimited(body.limited) : (wasActive && active && Number(existing.limited) === 1);
      const talentId = Object.hasOwn(body, 'talentId') ? parseTalentAssignment(ctx.db, body.talentId, existing.id) : existing.talent_id || '';
      const assignments = {
        towerIds: parseIdList(ctx.db, body.towerIds, 'towers', 'towerIds'),
        lobIds: parseIdList(ctx.db, body.lobIds, 'lobs', 'lobIds'),
        teamMemberIds: parseIdList(ctx.db, body.teamMemberIds, 'users', 'teamMemberIds'),
      };
      const currentAssignments = userScopeAssignments(ctx.db, existing.id);
      const wasLimited = Number(existing.limited) === 1;
      const wasAdministrator = existing.profile_id === ADMIN_PROFILE_ID;
      const isSelf = existing.id === actor.id;

      if ((wasAdministrator || profileId === ADMIN_PROFILE_ID) && (profileId !== existing.profile_id || wasAdministrator)) {
        assertCanManageAdministrators(actor, 'Solo un Administrador puede gestionar usuarios con el perfil Administrador.');
      }
      if (isSelf && wasActive && !active) {
        throw conflict('cannot_deactivate_self', 'No puedes desactivar tu propia cuenta.');
      }
      if (isSelf && profileId !== existing.profile_id && !canAdministerUsers(effectivePermissions(profileId, profile?.permissions))) {
        throw conflict('cannot_remove_own_access', 'No puedes quitarte tu propio acceso a Usuarios y perfiles.');
      }
      const losesAdministrator = wasAdministrator && wasActive && (profileId !== ADMIN_PROFILE_ID || !active);
      if (losesAdministrator && countActiveAdministrators(ctx.db, { excludingUserId: existing.id }) === 0) {
        throw conflict('last_administrator', 'Debe existir al menos un usuario activo con el perfil Administrador.');
      }
      const losesWritableAdministrator = wasAdministrator && wasActive && !wasLimited
        && (profileId !== ADMIN_PROFILE_ID || !active || limited);
      if (losesWritableAdministrator && countWritableAdministrators(ctx.db, { excludingUserId: existing.id }) === 0) {
        throw conflict('last_writable_administrator', 'Debe existir al menos un Administrador activo y sin limitar.');
      }

      const changes = {};
      if (name !== existing.name) changes.name = { from: existing.name, to: name };
      if (email !== existing.email) changes.email = { from: existing.email, to: email };
      if (profileId !== existing.profile_id) changes.profile = { from: existing.profile_name || '', to: profile?.name || '' };
      if (active !== wasActive) changes.active = { from: wasActive, to: active };
      if (limited !== wasLimited) changes.limited = { from: wasLimited, to: limited };
      if (talentId !== (existing.talent_id || '')) changes.talent = { from: existing.talent_id || '', to: talentId };
      const assignmentChanges = Object.fromEntries(Object.keys(assignments).filter((key) => assignments[key] !== null && JSON.stringify(assignments[key]) !== JSON.stringify(currentAssignments[key])).map((key) => [key, { from: currentAssignments[key], to: assignments[key] }]));
      if (Object.keys(assignmentChanges).length) changes.scopeAssignments = assignmentChanges;
      if (Object.keys(changes).length > 0) {
        ctx.db.prepare('UPDATE users SET name = ?, email = ?, profile_id = ?, role = ?, active = ?, limited = ?, talent_id = ?, updated_at = ? WHERE id = ?')
          .run(name, email, profileId, roleForProfile(profileId), active ? 1 : 0, limited ? 1 : 0, talentId || null, now, id);
        replaceUserScopeAssignments(ctx.db, id, assignments);
        // A deactivated account loses every open session immediately.
        if (wasActive && !active) destroyUserSessions(ctx.db, id);
        const action = Object.keys(changes).length === 1 && changes.active ? (active ? 'activated' : 'deactivated')
          : Object.keys(changes).length === 1 && changes.limited ? (limited ? 'limited' : 'limit_removed') : 'updated';
        appendEvent(ctx.db, { type: 'user', id, user: actor, action, detail: { changes }, now });
      }
      return mapAdminUser(getAdminUser(ctx.db, id));
    });
  } catch (error) {
    if (isTalentLinkConflict(error)) throw conflict('talent_already_linked', 'Esta persona ya está vinculada a otra cuenta.');
    if (isUniqueViolation(error)) throw conflict('email_taken', 'Ya existe una cuenta con ese email.');
    throw error;
  }
  sendJson(res, 200, { user: mapAssignedUser(ctx.db, getAdminUser(ctx.db, id)) });
}

async function resetUserPassword(ctx, req, res, actor, id) {
  const body = await readJson(req);
  const password = parseNewPassword(body.password);
  const existing = getAdminUser(ctx.db, id);
  if (!existing) throw new HttpError(404, 'not_found', 'El usuario no existe.');
  if (existing.id === actor.id) {
    throw conflict('cannot_reset_own_password', 'Para cambiar tu propia contraseña usa «Cambiar contraseña».');
  }
  if (existing.profile_id === ADMIN_PROFILE_ID) {
    assertCanManageAdministrators(actor, 'Solo un Administrador puede restablecer la contraseña de otro Administrador.');
  }
  const passwordHash = await hashPassword(password);
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    ctx.db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?').run(passwordHash, now, id);
    destroyUserSessions(ctx.db, id);
    appendEvent(ctx.db, { type: 'user', id, user: actor, action: 'password_reset', detail: { mustChangePassword: true }, now });
  });
  sendJson(res, 200, { user: mapAdminUser(getAdminUser(ctx.db, id)) });
}

/**
 * `POST /api/me/password` `{ currentPassword, newPassword }`. The current password is always
 * required, also in the forced change after a reset, so a hijacked session cannot take over the
 * account. Failures are throttled like logins. Other sessions of the user are closed; the current
 * one stays open.
 */
export async function changeOwnPassword(ctx, req, res, user) {
  const throttleKey = `password|${user.id}`;
  if (ctx.throttle.isBlocked(throttleKey)) {
    const retryAfter = ctx.throttle.retryAfterSeconds(throttleKey);
    res.setHeader('retry-after', String(retryAfter));
    throw new HttpError(429, 'too_many_attempts', `Demasiados intentos fallidos. Vuelve a intentarlo en ${retryAfter} segundos.`);
  }
  const body = await readJson(req);
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
  if (!currentPassword) throw validationError('La contraseña actual es obligatoria.', 'currentPassword');
  const newPassword = parseNewPassword(body.newPassword, 'newPassword');
  const row = ctx.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
    ctx.throttle.recordFailure(throttleKey);
    throw validationError('La contraseña actual no es correcta.', 'currentPassword');
  }
  ctx.throttle.clear(throttleKey);
  if (newPassword === currentPassword) throw validationError('La nueva contraseña debe ser distinta de la actual.', 'newPassword');
  const passwordHash = await hashPassword(newPassword);
  const now = ctx.now().toISOString();
  const token = readSessionToken(req, ctx.config.sessionSecret);
  withTransaction(ctx.db, () => {
    ctx.db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?').run(passwordHash, now, user.id);
    destroyUserSessions(ctx.db, user.id, { exceptToken: token });
    appendEvent(ctx.db, { type: 'user', id: user.id, user, action: 'password_changed', detail: {}, now });
  });
  sendNoContent(res);
}

const ADMIN_USER_PATTERN = /^\/api\/admin\/users\/([^/]+)$/;
const ADMIN_USER_RESET_PATTERN = /^\/api\/admin\/users\/([^/]+)\/reset-password$/;
const ADMIN_USER_EXPORT_PATTERN = /^\/api\/admin\/users\/([^/]+)\/export$/;
const ADMIN_USER_ANONYMIZE_PATTERN = /^\/api\/admin\/users\/([^/]+)\/anonymize$/;
const ADMIN_TALENT_ANONYMIZE_PATTERN = /^\/api\/admin\/talents\/([^/]+)\/anonymize$/;
const ADMIN_PROFILE_PATTERN = /^\/api\/admin\/profiles\/([^/]+)$/;

/**
 * Routes `/api/admin/*`. `actor` is the authenticated user already authorized for the route.
 * Returns the handler's promise, or null when the path is not an admin route.
 */
export function routeAdminApi(ctx, req, res, pathname, actor) {
  if (pathname === '/api/admin/scope-options') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return Promise.resolve(listScopeOptions(ctx, res));
  }
  const talentAnonymize = ADMIN_TALENT_ANONYMIZE_PATTERN.exec(pathname);
  if (talentAnonymize) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return anonymizeTalent(ctx, res, actor, decodeId(talentAnonymize[1]));
  }
  if (pathname === '/api/admin/users') {
    if (req.method === 'GET') return Promise.resolve(listUsers(ctx, res));
    if (req.method === 'POST') return createUser(ctx, req, res, actor);
    return rejectMethod(res, 'GET', 'POST');
  }
  const userExport = ADMIN_USER_EXPORT_PATTERN.exec(pathname);
  if (userExport) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return Promise.resolve(exportUserData(ctx, res, actor, decodeId(userExport[1])));
  }
  const anonymize = ADMIN_USER_ANONYMIZE_PATTERN.exec(pathname);
  if (anonymize) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return anonymizeUser(ctx, res, actor, decodeId(anonymize[1]));
  }
  const reset = ADMIN_USER_RESET_PATTERN.exec(pathname);
  if (reset) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return resetUserPassword(ctx, req, res, actor, decodeId(reset[1]));
  }
  const userItem = ADMIN_USER_PATTERN.exec(pathname);
  if (userItem) {
    if (req.method !== 'PATCH') return rejectMethod(res, 'PATCH');
    return updateUser(ctx, req, res, actor, decodeId(userItem[1]));
  }
  if (pathname === '/api/admin/profiles') {
    if (req.method === 'GET') return Promise.resolve(listProfiles(ctx, res));
    if (req.method === 'POST') return createProfile(ctx, req, res, actor);
    return rejectMethod(res, 'GET', 'POST');
  }
  const profileItem = ADMIN_PROFILE_PATTERN.exec(pathname);
  if (profileItem) {
    if (req.method === 'PATCH') return updateProfile(ctx, req, res, actor, decodeId(profileItem[1]));
    if (req.method === 'DELETE') return Promise.resolve(deleteProfile(ctx, res, actor, decodeId(profileItem[1])));
    return rejectMethod(res, 'PATCH', 'DELETE');
  }
  return null;
}
