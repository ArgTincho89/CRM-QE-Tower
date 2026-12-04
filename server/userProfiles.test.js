import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { closeDatabase, openDatabase } from './db.js';
import { resolveRouteAccess } from './authorization.js';
import { startTestServer } from './testing.js';
import { ADMIN_PROFILE_ID, MEMBER_PROFILE_ID, fullPermissions, memberPermissions, normalizePermissions } from '../src/permissions.js';

function legacyDatabase(prefix, users) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  const dbPath = path.join(dir, 'app.db');
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
    password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member', created_at TEXT NOT NULL)`);
  const insert = legacy.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const user of users) insert.run(user.id, `${user.id}@example.com`, user.id, 'hash', user.role, user.createdAt);
  legacy.close();
  return { dir, dbPath, cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) };
}

describe('user profiles migration', () => {
  test('seeds the system profiles and maps legacy roles, idempotently', () => {
    const fixture = legacyDatabase('crm-profiles-', [
      { id: 'u-admin', role: 'admin', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'u-member', role: 'member', createdAt: '2026-01-02T00:00:00.000Z' },
    ]);
    try {
      let db = openDatabase(fixture.dbPath);
      const profiles = db.prepare('SELECT id, name, is_system, permissions FROM profiles ORDER BY id').all();
      assert.deepEqual(profiles.map((row) => [row.id, row.name, row.is_system]), [[ADMIN_PROFILE_ID, 'Administrador', 1], [MEMBER_PROFILE_ID, 'Miembro', 1]]);
      assert.deepEqual(JSON.parse(profiles[0].permissions), fullPermissions());
      assert.deepEqual(JSON.parse(profiles[1].permissions), memberPermissions());
      const users = db.prepare('SELECT id, profile_id, active, must_change_password FROM users ORDER BY id').all().map((row) => ({ ...row }));
      assert.deepEqual(users, [
        { id: 'u-admin', profile_id: ADMIN_PROFILE_ID, active: 1, must_change_password: 0 },
        { id: 'u-member', profile_id: MEMBER_PROFILE_ID, active: 1, must_change_password: 0 },
      ]);
      // An administrator's later choice survives every boot.
      db.prepare("UPDATE profiles SET permissions = '{}' WHERE id = ?").run(MEMBER_PROFILE_ID);
      closeDatabase(db);
      db = openDatabase(fixture.dbPath);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM profiles').get().count), 2);
      assert.equal(db.prepare('SELECT permissions FROM profiles WHERE id = ?').get(MEMBER_PROFILE_ID).permissions, '{}');
      assert.equal(db.prepare("SELECT profile_id FROM users WHERE id = 'u-member'").get().profile_id, MEMBER_PROFILE_ID);
      closeDatabase(db);
    } finally {
      fixture.cleanup();
    }
  });

  test('a database without any admin promotes its oldest account once, so someone can manage users', () => {
    const fixture = legacyDatabase('crm-profiles-noadmin-', [
      { id: 'u-late', role: 'member', createdAt: '2026-03-01T00:00:00.000Z' },
      { id: 'u-first', role: 'member', createdAt: '2026-01-01T00:00:00.000Z' },
    ]);
    try {
      const db = openDatabase(fixture.dbPath);
      const rows = Object.fromEntries(db.prepare('SELECT id, profile_id, role FROM users').all().map((row) => [row.id, [row.profile_id, row.role]]));
      assert.deepEqual(rows, { 'u-first': [ADMIN_PROFILE_ID, 'admin'], 'u-late': [MEMBER_PROFILE_ID, 'member'] });
      closeDatabase(db);
    } finally {
      fixture.cleanup();
    }
  });
});

describe('route access table', () => {
  test('maps reads to view, writes to edit and deletes to delete', () => {
    const fixture = legacyDatabase('crm-route-access-', []);
    const db = openDatabase(fixture.dbPath);
    try {
      const modules = (method, pathname) => resolveRouteAccess(db, method, pathname).requirements.map((item) => `${item.modules.join('|')}:${item.action}`);
      assert.deepEqual(modules('GET', '/api/opportunities'), ['opportunities:view']);
      assert.deepEqual(modules('POST', '/api/opportunities'), ['opportunities:edit']);
      assert.deepEqual(modules('DELETE', '/api/opportunities/OP-000001'), ['opportunities:delete']);
      assert.deepEqual(modules('POST', '/api/initiatives/IN-000001/convert'), ['initiatives:edit', 'opportunities:edit']);
      assert.deepEqual(modules('GET', '/api/performance-reviews'), ['performance:view']);
      assert.deepEqual(modules('GET', '/api/talents'), ['people|training|performance|projects:view']);
      assert.deepEqual(modules('PATCH', '/api/talents/T-1'), ['people:edit']);
      assert.deepEqual(modules('POST', '/api/talents/reorder'), ['people:edit']);
      assert.deepEqual(modules('GET', '/api/clients'), []);
      assert.deepEqual(modules('DELETE', '/api/clients/C-1'), ['masterData:delete']);
      assert.deepEqual(modules('GET', '/api/reports/monthly'), ['reports:view']);
      assert.deepEqual(modules('POST', '/api/opportunities/OP-1/comments'), ['opportunities:view']);
      assert.deepEqual(modules('POST', '/api/delivery-projects/P-1/actions'), ['projects:edit']);
      assert.deepEqual(modules('GET', '/api/admin/users'), ['users:view']);
      assert.deepEqual(modules('DELETE', '/api/admin/profiles/x'), ['users:delete']);
      assert.equal(resolveRouteAccess(db, 'POST', '/api/auth/login').public, true);
    } finally {
      closeDatabase(db);
      fixture.cleanup();
    }
  });
});

describe('users and profiles API', () => {
  let app;
  let admin;
  let adminId;

  async function signIn(email, password = 'password123') {
    const response = await app.login({ email, password });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response;
  }

  async function createProfile(name, permissions) {
    const response = await app.json('POST', '/api/admin/profiles', { cookie: admin, body: { name, description: `${name} profile`, permissions } });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.profile;
  }

  async function createUser(email, profileId, password = 'initial-pass1') {
    const response = await app.json('POST', '/api/admin/users', { cookie: admin, body: { name: email.split('@')[0], email, profileId, password } });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    return response.body.user;
  }

  /** Creates a user with `profileId` and returns a session that already changed the initial password. */
  async function activeSession(email, profileId) {
    const user = await createUser(email, profileId);
    const login = await signIn(email, 'initial-pass1');
    const changed = await app.json('POST', '/api/me/password', { cookie: login.cookie, body: { currentPassword: 'initial-pass1', newPassword: 'password123' } });
    assert.equal(changed.status, 204, JSON.stringify(changed.body));
    return { user, cookie: login.cookie };
  }

  before(async () => {
    app = await startTestServer();
    const registered = await app.register({ email: 'admin@example.com', name: 'Admin One' });
    assert.equal(registered.status, 201);
    admin = registered.cookie;
    adminId = registered.body.user.id;
  });

  after(async () => {
    await app.cleanup();
  });

  test('new users registering with the invite code get the Miembro profile', async () => {
    const response = await app.register({ email: 'invited@example.com', name: 'Invited User' });
    assert.equal(response.status, 201);
    assert.deepEqual(response.body.user.profile, { id: MEMBER_PROFILE_ID, name: 'Miembro' });
    assert.deepEqual(response.body.user.permissions, memberPermissions());
    const forbidden = await app.json('GET', '/api/admin/users', { cookie: response.cookie });
    assert.equal(forbidden.status, 403);
    assert.equal(forbidden.body.error.code, 'forbidden');
    assert.match(forbidden.body.error.message, /permiso/);
    // Members keep every operational module, as before profiles existed.
    assert.equal((await app.json('GET', '/api/opportunities', { cookie: response.cookie })).status, 200);
    assert.equal((await app.json('GET', '/api/performance-reviews', { cookie: response.cookie })).status, 200);
  });

  test('anonymous requests stay 401 on protected routes', async () => {
    assert.equal((await app.json('GET', '/api/opportunities')).status, 401);
    assert.equal((await app.json('GET', '/api/admin/users')).status, 401);
  });

  test('a restricted profile gets 403 on create, delete and on modules it cannot view; Administrador gets 200', async () => {
    const readOnly = await createProfile('Consulta comercial', { opportunities: { view: true }, initiatives: { view: true }, calendar: { view: true } });
    assert.deepEqual(readOnly.permissions.opportunities, { view: true, edit: false, delete: false });
    const { cookie } = await activeSession('viewer@example.com', readOnly.id);

    const me = await app.json('GET', '/api/me', { cookie });
    assert.equal(me.body.user.profile.name, 'Consulta comercial');
    assert.equal(me.body.user.permissions.opportunities.view, true);
    assert.equal(me.body.user.permissions.agreements.view, false);

    const opportunity = { title: 'Permisos', account: 'Grupo Albor', amount: '1.000 €', stage: 'prospecting', tower: 'Data', owner: 'Ana', due: '12 jun', opportunityType: 'staffing' };
    const created = await app.json('POST', '/api/opportunities', { cookie: admin, body: opportunity });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const opportunityId = created.body.opportunity.id;

    const matrix = [
      ['GET', '/api/opportunities', 200],
      ['GET', `/api/opportunities/${opportunityId}/events`, 200],
      ['GET', `/api/opportunities/${opportunityId}/comments`, 200],
      ['POST', '/api/opportunities', 403, opportunity],
      ['PATCH', `/api/opportunities/${opportunityId}`, 403, { title: 'x' }],
      ['POST', `/api/opportunities/${opportunityId}/archive`, 403],
      ['DELETE', `/api/opportunities/${opportunityId}`, 403],
      ['POST', `/api/opportunities/${opportunityId}/actions`, 403, { text: 'Llamar', kind: 'note' }],
      ['GET', '/api/agreements', 403],
      ['GET', '/api/delivery-projects', 403],
      ['GET', '/api/performance-reviews', 403],
      ['GET', '/api/training-plan', 403],
      ['GET', '/api/talents', 403],
      ['GET', '/api/reports/monthly-snapshots', 403],
      ['POST', '/api/clients', 403, { name: 'Cliente' }],
      ['GET', '/api/clients', 200],
      ['GET', '/api/users', 200],
      ['GET', '/api/notifications', 200],
      ['GET', '/api/admin/profiles', 403],
    ];
    for (const [method, pathname, expected, body] of matrix) {
      const response = await app.json(method, pathname, { cookie, body });
      assert.equal(response.status, expected, `${method} ${pathname} → ${response.status} ${JSON.stringify(response.body)}`);
      if (expected === 403) assert.equal(response.body.error.code, 'forbidden');
    }
    // Commenting needs view only.
    const comment = await app.json('POST', `/api/opportunities/${opportunityId}/comments`, { cookie, body: { body: 'Visto' } });
    assert.equal(comment.status, 201);

    for (const [method, pathname, , body] of matrix.filter(([, , expected]) => expected === 403)) {
      const response = await app.json(method, pathname, { cookie: admin, body });
      assert.notEqual(response.status, 403, `admin ${method} ${pathname}`);
    }

    // Permission changes apply on the next request.
    const widened = await app.json('PATCH', `/api/admin/profiles/${readOnly.id}`, { cookie: admin, body: { permissions: { ...readOnly.permissions, agreements: { delete: true } } } });
    assert.equal(widened.status, 200);
    assert.deepEqual(widened.body.profile.permissions.agreements, { view: true, edit: false, delete: true });
    assert.equal((await app.json('GET', '/api/agreements', { cookie })).status, 200);
  });

  test('the calendar feed only lists actions of modules the user can view', async () => {
    const agreement = await app.json('POST', '/api/agreements', { cookie: admin, body: { title: 'Acuerdo' } });
    assert.equal(agreement.status, 201, JSON.stringify(agreement.body));
    const agreementId = agreement.body.agreement?.id;
    if (agreementId) {
      await app.json('POST', `/api/agreements/${agreementId}/actions`, { cookie: admin, body: { text: 'Renovar', dueDate: '2027-01-01' } });
    }
    const calendarOnly = await createProfile('Solo calendario', { calendar: { view: true } });
    const { cookie } = await activeSession('calendar@example.com', calendarOnly.id);
    const feed = await app.json('GET', '/api/actions', { cookie });
    assert.equal(feed.status, 200);
    assert.equal(feed.body.actions.length, 0);
    const adminFeed = await app.json('GET', '/api/actions', { cookie: admin });
    if (agreementId) assert.ok(adminFeed.body.actions.some((item) => item.entityType === 'agreement'));
  });

  test('profile names are unique (case-insensitive) and permissions are normalized', async () => {
    const created = await createProfile('Ventas', { reports: { export: true }, unknown: { view: true }, calendar: { delete: true } });
    assert.deepEqual(created.permissions.reports, { view: true, export: true });
    assert.deepEqual(created.permissions.calendar, { view: false });
    assert.equal(created.permissions.unknown, undefined);
    const duplicate = await app.json('POST', '/api/admin/profiles', { cookie: admin, body: { name: 'VENTAS' } });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.code, 'profile_name_taken');
  });

  test('lockout protections: system profile, profile in use, last admin, self changes', async () => {
    const adminProfile = await app.json('PATCH', `/api/admin/profiles/${ADMIN_PROFILE_ID}`, { cookie: admin, body: { permissions: memberPermissions() } });
    assert.equal(adminProfile.status, 409);
    assert.equal(adminProfile.body.error.code, 'system_profile_protected');
    assert.equal((await app.json('PATCH', `/api/admin/profiles/${ADMIN_PROFILE_ID}`, { cookie: admin, body: { name: '' } })).status, 400);
    assert.equal((await app.json('PATCH', `/api/admin/profiles/${ADMIN_PROFILE_ID}`, { cookie: admin, body: { name: 'Jefe' } })).status, 409);
    assert.equal((await app.json('DELETE', `/api/admin/profiles/${ADMIN_PROFILE_ID}`, { cookie: admin })).status, 409);
    assert.equal((await app.json('DELETE', `/api/admin/profiles/${MEMBER_PROFILE_ID}`, { cookie: admin })).status, 409);
    const description = await app.json('PATCH', `/api/admin/profiles/${ADMIN_PROFILE_ID}`, { cookie: admin, body: { description: 'Gestión completa' } });
    assert.equal(description.status, 200);

    const inUse = await createProfile('Con usuarios', { calendar: { view: true } });
    await createUser('assigned@example.com', inUse.id);
    const blocked = await app.json('DELETE', `/api/admin/profiles/${inUse.id}`, { cookie: admin });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'profile_in_use');
    assert.match(blocked.body.error.message, /1 usuario asignado/);
    const unused = await createProfile('Sin usuarios', {});
    assert.equal((await app.json('DELETE', `/api/admin/profiles/${unused.id}`, { cookie: admin })).status, 200);

    // The only active administrator cannot be demoted or deactivated, not even by themselves.
    const selfDeactivate = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: admin, body: { active: false } });
    assert.equal(selfDeactivate.status, 409);
    assert.equal(selfDeactivate.body.error.code, 'cannot_deactivate_self');
    const selfDemote = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: admin, body: { profileId: MEMBER_PROFILE_ID } });
    assert.equal(selfDemote.status, 409);
    assert.equal(selfDemote.body.error.code, 'cannot_remove_own_access');

    const second = await activeSession('second-admin@example.com', ADMIN_PROFILE_ID);
    const demoteFirst = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: second.cookie, body: { profileId: MEMBER_PROFILE_ID } });
    assert.equal(demoteFirst.status, 200);
    const demoteLast = await app.json('PATCH', `/api/admin/users/${second.user.id}`, { cookie: second.cookie, body: { profileId: MEMBER_PROFILE_ID } });
    assert.equal(demoteLast.status, 409);
    // Restore the first administrator for the following tests.
    const restored = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: second.cookie, body: { profileId: ADMIN_PROFILE_ID } });
    assert.equal(restored.status, 200);
    const lastAdmin = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: second.cookie, body: { active: false } });
    assert.equal(lastAdmin.status, 200);
    const nowLast = await app.json('PATCH', `/api/admin/users/${second.user.id}`, { cookie: second.cookie, body: { active: false } });
    assert.equal(nowLast.status, 409);
    const reactivated = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: second.cookie, body: { active: true } });
    assert.equal(reactivated.status, 200);
    admin = (await signIn('admin@example.com')).cookie;
  });

  test('a users manager without the Administrador profile cannot grant or manage administrators', async () => {
    const managers = await createProfile('Gestores', { users: { view: true, edit: true } });
    const manager = await activeSession('manager@example.com', managers.id);
    const grant = await app.json('POST', '/api/admin/users', { cookie: manager.cookie, body: { name: 'X', email: 'x@example.com', profileId: ADMIN_PROFILE_ID, password: 'initial-pass1' } });
    assert.equal(grant.status, 403);
    const resetAdmin = await app.json('POST', `/api/admin/users/${adminId}/reset-password`, { cookie: manager.cookie, body: { password: 'another-pass1' } });
    assert.equal(resetAdmin.status, 403);
    const ownAccess = await app.json('PATCH', `/api/admin/profiles/${managers.id}`, { cookie: manager.cookie, body: { permissions: { users: { view: true } } } });
    assert.equal(ownAccess.status, 409);
    assert.equal(ownAccess.body.error.code, 'cannot_remove_own_access');
  });

  test('deactivation revokes sessions immediately and inactive accounts cannot log in', async () => {
    const { user, cookie } = await activeSession('leaver@example.com', MEMBER_PROFILE_ID);
    assert.equal((await app.json('GET', '/api/me', { cookie })).status, 200);
    const deactivated = await app.json('PATCH', `/api/admin/users/${user.id}`, { cookie: admin, body: { active: false } });
    assert.equal(deactivated.status, 200);
    assert.equal(deactivated.body.user.active, false);
    assert.equal(Number(app.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?').get(user.id).count), 0);
    assert.equal((await app.json('GET', '/api/me', { cookie })).status, 401);
    const login = await app.login({ email: 'leaver@example.com', password: 'password123' });
    assert.equal(login.status, 403);
    assert.equal(login.body.error.code, 'account_disabled');
    assert.equal(login.setCookie, null);
    const wrongPassword = await app.login({ email: 'leaver@example.com', password: 'wrong-password' });
    assert.equal(wrongPassword.status, 401);
  });

  test('must_change_password blocks the app until the password changes', async () => {
    await createUser('newcomer@example.com', MEMBER_PROFILE_ID);
    const login = await signIn('newcomer@example.com', 'initial-pass1');
    assert.equal(login.body.user.mustChangePassword, true);
    const blocked = await app.json('GET', '/api/opportunities', { cookie: login.cookie });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error.code, 'password_change_required');
    assert.equal((await app.json('GET', '/api/me', { cookie: login.cookie })).status, 200);

    const wrongCurrent = await app.json('POST', '/api/me/password', { cookie: login.cookie, body: { currentPassword: 'nope', newPassword: 'brand-new-pass' } });
    assert.equal(wrongCurrent.status, 400);
    assert.equal(wrongCurrent.body.error.field, 'currentPassword');
    const tooShort = await app.json('POST', '/api/me/password', { cookie: login.cookie, body: { currentPassword: 'initial-pass1', newPassword: 'short' } });
    assert.equal(tooShort.status, 400);
    const same = await app.json('POST', '/api/me/password', { cookie: login.cookie, body: { currentPassword: 'initial-pass1', newPassword: 'initial-pass1' } });
    assert.equal(same.status, 400);

    const changed = await app.json('POST', '/api/me/password', { cookie: login.cookie, body: { currentPassword: 'initial-pass1', newPassword: 'brand-new-pass' } });
    assert.equal(changed.status, 204);
    const me = await app.json('GET', '/api/me', { cookie: login.cookie });
    assert.equal(me.body.user.mustChangePassword, false);
    assert.equal((await app.json('GET', '/api/opportunities', { cookie: login.cookie })).status, 200);
    assert.equal((await app.login({ email: 'newcomer@example.com', password: 'initial-pass1' })).status, 401);
    assert.equal((await app.login({ email: 'newcomer@example.com', password: 'brand-new-pass' })).status, 200);
  });

  test('an admin password reset closes the sessions and forces a new password', async () => {
    const { user, cookie } = await activeSession('forgetful@example.com', MEMBER_PROFILE_ID);
    const reset = await app.json('POST', `/api/admin/users/${user.id}/reset-password`, { cookie: admin, body: { password: 'temporary-pass1' } });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.user.mustChangePassword, true);
    assert.equal((await app.json('GET', '/api/me', { cookie })).status, 401);
    const login = await signIn('forgetful@example.com', 'temporary-pass1');
    assert.equal(login.body.user.mustChangePassword, true);
    const own = await app.json('POST', `/api/admin/users/${adminId}/reset-password`, { cookie: admin, body: { password: 'temporary-pass1' } });
    assert.equal(own.status, 409);
    const weak = await app.json('POST', `/api/admin/users/${user.id}/reset-password`, { cookie: admin, body: { password: 'short' } });
    assert.equal(weak.status, 400);
  });

  test('user and profile changes are audited with actor and fields, never password data', async () => {
    const profile = await createProfile('Auditoría', { calendar: { view: true } });
    const user = await createUser('audited@example.com', profile.id, 'secret-initial-1');
    await app.json('PATCH', `/api/admin/users/${user.id}`, { cookie: admin, body: { name: 'Audited Renamed', profileId: MEMBER_PROFILE_ID } });
    await app.json('POST', `/api/admin/users/${user.id}/reset-password`, { cookie: admin, body: { password: 'secret-reset-22' } });
    await app.json('PATCH', `/api/admin/profiles/${profile.id}`, { cookie: admin, body: { permissions: { calendar: { view: true }, reports: { view: true } } } });

    const userEvents = app.db.prepare("SELECT action, user_id, user_name, detail FROM entity_events WHERE entity_type = 'user' AND entity_id = ? ORDER BY id").all(user.id);
    assert.deepEqual(userEvents.map((row) => row.action), ['created', 'updated', 'password_reset']);
    for (const row of userEvents) {
      assert.equal(row.user_id, adminId);
      assert.equal(row.user_name, 'Admin One');
    }
    assert.deepEqual(JSON.parse(userEvents[1].detail).changes, {
      name: { from: 'audited', to: 'Audited Renamed' },
      profile: { from: 'Auditoría', to: 'Miembro' },
    });
    const profileEvents = app.db.prepare("SELECT action, detail FROM entity_events WHERE entity_type = 'profile' AND entity_id = ? ORDER BY id").all(profile.id);
    assert.deepEqual(profileEvents.map((row) => row.action), ['created', 'updated']);
    assert.deepEqual(JSON.parse(profileEvents[1].detail).permissions, { added: ['reports.view'], removed: [] });

    const everything = app.db.prepare("SELECT detail FROM entity_events WHERE entity_type IN ('user', 'profile')").all().map((row) => row.detail).join('\n');
    for (const secret of ['secret-initial-1', 'secret-reset-22', 'password123', 'scrypt$']) assert.ok(!everything.includes(secret), `audit leaked ${secret}`);
    assert.doesNotMatch(everything, /password_hash|"password"/);
  });

  test('the users list exposes profile, state and last access but no secrets', async () => {
    const response = await app.json('GET', '/api/admin/users', { cookie: admin });
    assert.equal(response.status, 200);
    const row = response.body.users.find((item) => item.id === adminId);
    assert.equal(row.profileName, 'Administrador');
    assert.equal(row.active, true);
    assert.ok(row.lastAccessAt);
    for (const item of response.body.users) assert.equal(Object.hasOwn(item, 'passwordHash') || Object.hasOwn(item, 'password_hash'), false);
    const profiles = await app.json('GET', '/api/admin/profiles', { cookie: admin });
    const adminProfile = profiles.body.profiles.find((item) => item.id === ADMIN_PROFILE_ID);
    assert.equal(adminProfile.isSystem, true);
    assert.equal(adminProfile.locked, true);
    assert.ok(adminProfile.userCount >= 1);
    assert.deepEqual(normalizePermissions(adminProfile.permissions), fullPermissions());
  });

  test('resources require the Recursos permission', async () => {
    const noResources = await createProfile('Sin recursos', { calendar: { view: true } });
    const { cookie } = await activeSession('noresources@example.com', noResources.id);
    const response = await fetch(`${app.baseUrl}/resources/doc.html`, { headers: { cookie } });
    assert.equal(response.status, 403);
    const allowed = await fetch(`${app.baseUrl}/resources/doc.html`, { headers: { cookie: admin } });
    assert.equal(allowed.status, 200);
  });
});
