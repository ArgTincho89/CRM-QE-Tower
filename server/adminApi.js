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
  PERMISSION_MODULES,
  USERS_MODULE,
  fullPermissions,
  hasPermission,
  normalizePermissions,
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
  const id = randomUUID();
  const now = ctx.now().toISOString();
  try {
    withTransaction(ctx.db, () => {
      ctx.db.prepare('INSERT INTO profiles (id, name, description, is_system, permissions, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)')
        .run(id, name, description, JSON.stringify(permissions), now, now);
      appendEvent(ctx.db, { type: 'profile', id, user: actor, action: 'created', detail: { name, description, permissions: grantedKeys(permissions) }, now });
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
      const name = Object.hasOwn(body, 'name') ? parseProfileName(body.name) : existing.name;
      const description = Object.hasOwn(body, 'description') ? parseProfileDescription(body.description) : existing.description;
      const permissions = Object.hasOwn(body, 'permissions') ? parsePermissions(body.permissions) : currentPermissions;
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
      if (Object.keys(changes).length > 0 || permissionsChanged) {
        ctx.db.prepare('UPDATE profiles SET name = ?, description = ?, permissions = ?, updated_at = ? WHERE id = ?')
          .run(name, description, JSON.stringify(isAdminProfile ? fullPermissions() : permissions), now, id);
        appendEvent(ctx.db, { type: 'profile', id, user: actor, action: 'updated', detail: { changes, ...(permissionsChanged ? { permissions: diff } : {}) }, now });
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
    u.updated_at, u.last_login_at, p.name AS profile_name,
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
    mustChangePassword: Number(row.must_change_password) === 1,
    lastAccessAt: lastAccess,
    createdAt: row.created_at,
  };
}

function getAdminUser(db, id) {
  return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(id);
}

function countActiveAdministrators(db, { excludingUserId = null } = {}) {
  return Number(db.prepare('SELECT COUNT(*) AS count FROM users WHERE profile_id = ? AND active = 1 AND id <> ?')
    .get(ADMIN_PROFILE_ID, excludingUserId ?? '').count);
}

function assertCanManageAdministrators(actor, message) {
  if (!isAdministrator(actor)) throw new HttpError(403, 'forbidden', message);
}

function listUsers(ctx, res) {
  const rows = ctx.db.prepare(`${USER_SELECT} ORDER BY u.name COLLATE NOCASE, u.id`).all();
  sendJson(res, 200, { users: rows.map(mapAdminUser) });
}

async function createUser(ctx, req, res, actor) {
  const body = await readJson(req);
  const name = parseUserName(body.name);
  const email = parseUserEmail(body.email);
  const profile = requireProfile(ctx.db, body.profileId);
  const password = parseNewPassword(body.password);
  if (profile.id === ADMIN_PROFILE_ID) {
    assertCanManageAdministrators(actor, 'Solo un Administrador puede asignar el perfil Administrador.');
  }
  const passwordHash = await hashPassword(password);
  const id = randomUUID();
  const now = ctx.now().toISOString();
  try {
    withTransaction(ctx.db, () => {
      ctx.db.prepare(`INSERT INTO users (id, email, name, password_hash, role, created_at, profile_id, active, must_change_password, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`).run(id, email, name, passwordHash, roleForProfile(profile.id), now, profile.id, now);
      appendEvent(ctx.db, { type: 'user', id, user: actor, action: 'created', detail: { name, email, profile: profile.name, active: true }, now });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('email_taken', 'Ya existe una cuenta con ese email.');
    throw error;
  }
  sendJson(res, 201, { user: mapAdminUser(getAdminUser(ctx.db, id)) });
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

      const changes = {};
      if (name !== existing.name) changes.name = { from: existing.name, to: name };
      if (email !== existing.email) changes.email = { from: existing.email, to: email };
      if (profileId !== existing.profile_id) changes.profile = { from: existing.profile_name || '', to: profile?.name || '' };
      if (active !== wasActive) changes.active = { from: wasActive, to: active };
      if (Object.keys(changes).length > 0) {
        ctx.db.prepare('UPDATE users SET name = ?, email = ?, profile_id = ?, role = ?, active = ?, updated_at = ? WHERE id = ?')
          .run(name, email, profileId, roleForProfile(profileId), active ? 1 : 0, now, id);
        // A deactivated account loses every open session immediately.
        if (wasActive && !active) destroyUserSessions(ctx.db, id);
        const action = Object.keys(changes).length === 1 && changes.active ? (active ? 'activated' : 'deactivated') : 'updated';
        appendEvent(ctx.db, { type: 'user', id, user: actor, action, detail: { changes }, now });
      }
      return mapAdminUser(getAdminUser(ctx.db, id));
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict('email_taken', 'Ya existe una cuenta con ese email.');
    throw error;
  }
  sendJson(res, 200, { user });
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
const ADMIN_PROFILE_PATTERN = /^\/api\/admin\/profiles\/([^/]+)$/;

/**
 * Routes `/api/admin/*`. `actor` is the authenticated user already authorized for the route.
 * Returns the handler's promise, or null when the path is not an admin route.
 */
export function routeAdminApi(ctx, req, res, pathname, actor) {
  if (pathname === '/api/admin/users') {
    if (req.method === 'GET') return Promise.resolve(listUsers(ctx, res));
    if (req.method === 'POST') return createUser(ctx, req, res, actor);
    return rejectMethod(res, 'GET', 'POST');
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
