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
      assert.deepEqual(profiles.map((row) => row.id), ['administrator', 'commercial-manager', 'member', 'qe-direction', 'team-lead']);
      assert.ok(profiles.every((row) => Number(row.is_system) === 1));
      assert.deepEqual(JSON.parse(profiles.find((row) => row.id === ADMIN_PROFILE_ID).permissions), fullPermissions());
      assert.deepEqual(JSON.parse(profiles.find((row) => row.id === MEMBER_PROFILE_ID).permissions), memberPermissions());
      const users = db.prepare('SELECT id, profile_id, active, must_change_password FROM users ORDER BY id').all().map((row) => ({ ...row }));
      assert.deepEqual(users, [
        { id: 'u-admin', profile_id: ADMIN_PROFILE_ID, active: 1, must_change_password: 0 },
        { id: 'u-member', profile_id: MEMBER_PROFILE_ID, active: 1, must_change_password: 0 },
      ]);
      // An administrator's later choice survives every boot.
      db.prepare("UPDATE profiles SET permissions = '{}' WHERE id = ?").run(MEMBER_PROFILE_ID);
      closeDatabase(db);
      db = openDatabase(fixture.dbPath);
       assert.equal(Number(db.prepare('SELECT COUNT(*) AS count FROM profiles').get().count), 5);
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
      assert.deepEqual(modules('GET', '/api/resources/previews/00000000-0000-4000-8000-000000000000'), ['resources:view']);
      assert.deepEqual(modules('POST', '/api/opportunities/OP-1/comments'), ['opportunities:view']);
      assert.deepEqual(modules('POST', '/api/delivery-projects/P-1/actions'), ['projects:edit']);
      assert.deepEqual(modules('GET', '/api/admin/users'), ['users:view']);
      assert.deepEqual(modules('GET', '/api/admin/users/u1/export'), ['users:export']);
      assert.deepEqual(modules('POST', '/api/admin/users/u1/anonymize'), ['users:delete']);
      assert.deepEqual(modules('POST', '/api/admin/talents/T-1/anonymize'), ['users:delete']);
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

  async function createProfile(name, permissions, scopes = {}) {
    const response = await app.json('POST', '/api/admin/profiles', { cookie: admin, body: { name, description: `${name} profile`, permissions, scopes } });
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
    assert.equal((await app.json('GET', '/api/talents/T-PRIVATE')).status, 401);
  });

  test('milestone completion enforces the owning record scope on direct item PATCH requests', async () => {
    try {
      const now = new Date().toISOString();
      for (const [id, name] of [['TOWER-IN-SCOPE', 'In scope'], ['TOWER-OUT-OF-SCOPE', 'Out of scope']]) {
        app.db.prepare('INSERT INTO towers (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, now, now);
      }
      const createOpportunity = async (id, towerId, tower) => {
        const created = await app.json('POST', '/api/opportunities', {
          cookie: admin,
          body: { title: id, account: 'Scope test', amount: '0', stage: 'prospecting', tower, towerId, owner: 'Scope owner', due: '', opportunityType: 'staffing' },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        return created.body.opportunity;
      };
      const inScope = await createOpportunity('In scope opportunity', 'TOWER-IN-SCOPE', 'In scope');
      const outOfScope = await createOpportunity('Out of scope opportunity', 'TOWER-OUT-OF-SCOPE', 'Out of scope');
      const inScopeMilestone = await app.json('POST', `/api/opportunities/${inScope.id}/milestones`, { cookie: admin, body: { title: 'Scoped milestone', dueDate: '2026-12-10' } });
      const outOfScopeMilestone = await app.json('POST', `/api/opportunities/${outOfScope.id}/milestones`, { cookie: admin, body: { title: 'Hidden milestone', dueDate: '2026-12-10' } });
      const profile = await createProfile('Opportunity milestone scope', { opportunities: { view: true, edit: true } }, { opportunities: 'towers' });
      const scoped = await activeSession('milestone-scope@example.com', profile.id);
      app.db.prepare('INSERT INTO user_scope_towers (user_id, tower_id) VALUES (?, ?)').run(scoped.user.id, 'TOWER-IN-SCOPE');

      assert.equal((await app.json('GET', '/api/resources/previews/00000000-0000-4000-8000-000000000000', { cookie: scoped.cookie })).status, 403);

      const allowed = await app.json('PATCH', `/api/milestones/${inScopeMilestone.body.milestone.id}`, { cookie: scoped.cookie, body: { completed: true } });
      assert.equal(allowed.status, 200);
      assert.equal(allowed.body.milestone.completed, true);
      const denied = await app.json('PATCH', `/api/milestones/${outOfScopeMilestone.body.milestone.id}`, { cookie: scoped.cookie, body: { completed: true } });
      assert.equal(denied.status, 404);
    } finally {
      app.db.prepare('DELETE FROM user_scope_towers WHERE tower_id IN (?, ?)').run('TOWER-IN-SCOPE', 'TOWER-OUT-OF-SCOPE');
      app.db.prepare('DELETE FROM opportunities WHERE title IN (?, ?)').run('In scope opportunity', 'Out of scope opportunity');
      app.db.prepare('DELETE FROM towers WHERE id IN (?, ?)').run('TOWER-IN-SCOPE', 'TOWER-OUT-OF-SCOPE');
    }
  });

  test('own and team people scopes filter lists and direct IDs without inferring identity', async () => {
    const now = new Date().toISOString();
    const addTalent = app.db.prepare('INSERT INTO talents (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)');
    addTalent.run('T-OWN-SCOPE', 'Own Scope Person', now, now);
    addTalent.run('T-TEAM-SCOPE', 'Team Scope Person', now, now);
    addTalent.run('T-OTHER-SCOPE', 'Other Scope Person', now, now);

    const ownProfile = await createProfile('Own scope profile', { people: { view: true, edit: true } }, { people: 'own' });
    const own = await activeSession('own-scope@example.com', ownProfile.id);
    assert.equal((await app.json('PATCH', `/api/admin/users/${own.user.id}`, { cookie: admin, body: { talentId: 'T-OWN-SCOPE' } })).status, 200);
    const ownRows = await app.json('GET', '/api/talents', { cookie: own.cookie });
    assert.deepEqual(ownRows.body.records.map((row) => row.id), ['T-OWN-SCOPE']);
    assert.equal((await app.json('GET', '/api/talents/T-OTHER-SCOPE', { cookie: own.cookie })).status, 404);
    assert.equal((await app.json('PATCH', '/api/talents/T-OTHER-SCOPE', { cookie: own.cookie, body: { name: 'Out of scope' } })).status, 404);

    const memberProfile = await createProfile('Team member scope profile', { people: { view: true } }, { people: 'own' });
    const member = await activeSession('team-member-scope@example.com', memberProfile.id);
    const duplicateLink = await app.json('PATCH', `/api/admin/users/${member.user.id}`, { cookie: admin, body: { talentId: 'T-OWN-SCOPE' } });
    assert.equal(duplicateLink.status, 409);
    assert.equal(duplicateLink.body.error.code, 'talent_already_linked');
    assert.equal((await app.json('PATCH', `/api/admin/users/${member.user.id}`, { cookie: admin, body: { talentId: 'T-TEAM-SCOPE' } })).status, 200);
    const managerProfile = await createProfile('Team scope profile', { people: { view: true, edit: true } }, { people: 'team' });
    const manager = await activeSession('team-lead-scope@example.com', managerProfile.id);
    assert.equal((await app.json('PATCH', `/api/admin/users/${manager.user.id}`, { cookie: admin, body: { teamMemberIds: [member.user.id] } })).status, 200);
    const teamRows = await app.json('GET', '/api/talents', { cookie: manager.cookie });
    assert.deepEqual(teamRows.body.records.map((row) => row.id).sort(), ['T-TEAM-SCOPE']);
    assert.equal((await app.json('GET', '/api/talents/T-OTHER-SCOPE', { cookie: manager.cookie })).status, 404);
  });

  test('assigned tower scopes filter opportunities and profile changes apply on the next request', async () => {
    const now = new Date().toISOString();
    const addTower = app.db.prepare('INSERT INTO towers (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)');
    addTower.run('TOWER-SCOPE-A', 'Scope Tower A', now, now);
    addTower.run('TOWER-SCOPE-B', 'Scope Tower B', now, now);
    const createOpportunity = async (towerId, title) => {
      const response = await app.json('POST', '/api/opportunities', { cookie: admin, body: {
        title, account: 'Grupo Albor', amount: '1000', stage: 'prospecting', tower: towerId, towerId, towerIds: [towerId],
        owner: 'Ana', due: '12 jun', opportunityType: 'staffing',
      } });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      return response.body.opportunity.id;
    };
    const allowedId = await createOpportunity('TOWER-SCOPE-A', 'Assigned tower opportunity');
    const deniedOpportunityId = await createOpportunity('TOWER-SCOPE-B', 'Unassigned tower opportunity');
    for (const [id, text] of [[allowedId, 'Allowed tower action'], [deniedOpportunityId, 'Hidden tower action']]) {
      const action = await app.json('POST', `/api/opportunities/${id}/actions`, { cookie: admin, body: { text, kind: 'action', dueDate: '2026-12-20' } });
      assert.equal(action.status, 201, JSON.stringify(action.body));
    }
    const profile = await createProfile('Tower scope profile', {
      opportunities: { view: true }, calendar: { view: true }, reports: { view: true, export: true },
    }, { opportunities: 'towers' });
    const scoped = await activeSession('tower-scope@example.com', profile.id);
    assert.equal((await app.json('PATCH', `/api/admin/users/${scoped.user.id}`, { cookie: admin, body: { towerIds: ['TOWER-SCOPE-A'] } })).status, 200);
    let rows = await app.json('GET', '/api/opportunities', { cookie: scoped.cookie });
    assert.deepEqual(rows.body.opportunities.map((row) => row.id), [allowedId]);
    assert.equal((await app.json('GET', `/api/opportunities/${rows.body.opportunities[0].id}/events`, { cookie: scoped.cookie })).status, 200);
    const deniedId = app.db.prepare("SELECT id FROM opportunities WHERE title = 'Unassigned tower opportunity'").get().id;
    assert.equal((await app.json('GET', `/api/opportunities/${deniedId}/events`, { cookie: scoped.cookie })).status, 404);
    const calendar = await app.json('GET', '/api/actions', { cookie: scoped.cookie });
    assert.deepEqual(calendar.body.actions.map((item) => item.text), ['Allowed tower action']);
    const annual = await app.json('GET', `/api/reports/monthly?year=${new Date().getUTCFullYear()}`, { cookie: scoped.cookie });
    assert.equal(annual.body.months.reduce((sum, month) => sum + month.opportunities.total, 0), 1);
    assert.equal((await app.json('PATCH', `/api/admin/profiles/${profile.id}`, { cookie: admin, body: { scopes: { opportunities: 'global' } } })).status, 200);
    rows = await app.json('GET', '/api/opportunities', { cookie: scoped.cookie });
    assert.equal(rows.body.opportunities.length, 2);
  });

  test('report aggregates omit source modules the profile cannot view', async () => {
    const now = new Date().toISOString();
    const opportunity = await app.json('POST', '/api/opportunities', { cookie: admin, body: {
      title: 'Report permission fixture', account: 'Grupo Albor', amount: '1000', stage: 'prospecting', tower: 'Data', owner: 'Ana', due: '12 jun', opportunityType: 'staffing',
    } });
    assert.equal(opportunity.status, 201);

    const reportsOnly = await createProfile('Reports only', { reports: { view: true } });
    const deniedSources = await activeSession('reports-only@example.com', reportsOnly.id);
    const denied = await app.json('GET', `/api/reports/monthly?year=${new Date().getUTCFullYear()}`, { cookie: deniedSources.cookie });
    assert.equal(denied.status, 200);
    assert.equal(denied.body.totals.opportunities.total, 0);
    assert.equal(denied.body.totals.initiativesWorked, 0);
    assert.equal((await app.json('GET', '/api/reports/monthly-snapshots', { cookie: deniedSources.cookie })).status, 403);
    const liveDenied = await app.json('GET', '/api/reports/monthly-live', { cookie: deniedSources.cookie });
    assert.equal(liveDenied.status, 200);
    assert.equal(liveDenied.body.report.opportunities.created.count, 0);

    const permittedProfile = await createProfile('Opportunity reports', { reports: { view: true }, opportunities: { view: true } });
    const permitted = await activeSession('opportunity-reports@example.com', permittedProfile.id);
    const allowed = await app.json('GET', `/api/reports/monthly?year=${new Date().getUTCFullYear()}`, { cookie: permitted.cookie });
    assert.equal(allowed.status, 200);
    assert.ok(allowed.body.totals.opportunities.total > 0);
    assert.equal((await app.json('GET', '/api/opportunities', { cookie: deniedSources.cookie })).status, 403);
  });

  test('training strategies require a derivable global data scope', async () => {
    const created = await app.json('POST', '/api/training-strategies', { cookie: admin, body: { year: 2096, title: 'Scoped strategy fixture' } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const strategyId = created.body.record.id;

    const globalProfile = await createProfile('Global strategy reader', { training: { view: true } });
    const globalReader = await activeSession('global-strategy@example.com', globalProfile.id);
    const visible = await app.json('GET', '/api/training-strategies', { cookie: globalReader.cookie });
    assert.equal(visible.status, 200);
    assert.ok(visible.body.records.some((record) => record.id === strategyId));
    assert.equal((await app.json('GET', `/api/training-strategies/${strategyId}`, { cookie: globalReader.cookie })).status, 405);

    for (const scope of ['own', 'team', 'towers']) {
      const scopedProfile = await createProfile(`${scope} strategy reader`, { training: { view: true } }, { training: scope });
      const scopedReader = await activeSession(`${scope}-strategy@example.com`, scopedProfile.id);
      const list = await app.json('GET', '/api/training-strategies', { cookie: scopedReader.cookie });
      assert.equal(list.status, 403);
      assert.equal(list.body.error.code, 'scope_unavailable');
      assert.equal((await app.json('GET', `/api/training-strategies/${strategyId}`, { cookie: scopedReader.cookie })).status, 403);
    }
  });

  test('user export is explicit and admin anonymization scrubs linked identity data while preserving stable relations', async () => {
    const viewOnly = await createProfile('User data viewer', { users: { view: true } });
    const viewer = await activeSession('user-data-viewer@example.com', viewOnly.id);
    const target = await activeSession('privacy.target@example.com', MEMBER_PROFILE_ID);
    const targetId = target.user.id;
    const deniedExport = await app.json('GET', `/api/admin/users/${targetId}/export`, { cookie: viewer.cookie });
    assert.equal(deniedExport.status, 403);

    const exportProfile = await createProfile('User data exporter', { users: { export: true } });
    const exporter = await activeSession('user-data-exporter@example.com', exportProfile.id);
    const exported = await app.json('GET', `/api/admin/users/${targetId}/export`, { cookie: exporter.cookie });
    assert.equal(exported.status, 200);
    assert.equal(exported.body.account.email, 'privacy.target@example.com');

    const adminOnlyProfile = await createProfile('Delete permission without admin', { users: { delete: true } });
    const nonAdmin = await activeSession('non-admin-anonymizer@example.com', adminOnlyProfile.id);
    const deniedAnonymize = await app.json('POST', `/api/admin/users/${targetId}/anonymize`, { cookie: nonAdmin.cookie, body: {} });
    assert.equal(deniedAnonymize.status, 403);
    const deniedTalentAnonymize = await app.json('POST', '/api/admin/talents/T-NOT-OWNED/anonymize', { cookie: nonAdmin.cookie, body: {} });
    assert.equal(deniedTalentAnonymize.status, 403);

    const talentId = 'T-ANON-PRIVACY';
    const createdAt = new Date().toISOString();
    const snapshotOpportunity = await app.json('POST', '/api/opportunities', { cookie: admin, body: {
      title: 'Anonymization snapshot fixture', account: 'Grupo Albor', amount: '1000', stage: 'prospecting', tower: 'Data', owner: 'Ana', due: '12 jun', opportunityType: 'staffing',
    } });
    assert.equal(snapshotOpportunity.status, 201);
    app.db.prepare('INSERT INTO talents (id, name, first_name, last_name, second_last_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(talentId, 'Privacy Talent', 'Privacy', 'Talent', '', createdAt, createdAt);
    app.db.prepare('UPDATE talents SET location = ?, category = ?, profile = ?, level_category = ?, role = ? WHERE id = ?')
      .run('Madrid', 'QA Engineer', 'Automation', 'Senior', 'Engineer', talentId);
    app.db.prepare(`INSERT INTO activity_catalog (id, name, created_at) VALUES ('ACT-ANON-PRIVACY', 'Privacy activity', ?)`)
      .run(createdAt);
    app.db.prepare(`INSERT INTO talent_skills (id, talent_id, activity_id, certificate, comment, career_level, created_at, updated_at)
      VALUES ('SKILL-ANON-PRIVACY', ?, 'ACT-ANON-PRIVACY', ?, ?, ?, ?, ?)`)
      .run(talentId, 'Privacy Subject Certificate', 'PRIVACY SUBJECT and privacy talent wrote this', 'Privacy Subject - Talent', createdAt, createdAt);
    app.db.prepare(`INSERT INTO assignments (id, talent_id, percentage, created_at, updated_at)
      VALUES ('ASSIGN-ANON-PRIVACY', ?, 40, ?, ?)`)
      .run(talentId, createdAt, createdAt);
    app.db.prepare(`INSERT INTO training_plan (id, talent_id, task, course_name, evidence, next_step, created_at, updated_at)
      VALUES ('PLAN-ANON-PRIVACY', ?, ?, ?, ?, ?, ?, ?)`)
      .run(talentId, 'Privacy Subject follow-up', 'Privacy Talent course', 'privacy.target@example.com', 'PRIVACY SUBJECT next step', createdAt, createdAt);
    app.db.prepare(`INSERT INTO training_catalog (id, name, created_at, updated_at) VALUES ('COURSE-ANON-PRIVACY', 'Privacy certification', ?, ?)`)
      .run(createdAt, createdAt);
    app.db.prepare(`INSERT INTO talent_certifications (id, talent_id, course_id, notes, created_at, updated_at)
      VALUES ('CERT-ANON-PRIVACY', ?, 'COURSE-ANON-PRIVACY', ?, ?, ?)`)
      .run(talentId, 'Privacy Subject earned this', createdAt, createdAt);
    app.db.prepare(`INSERT INTO performance_reviews (id, talent_id, year, objective, notes, result_comment, created_at, updated_at)
      VALUES ('REVIEW-ANON-PRIVACY', ?, 2026, ?, ?, ?, ?, ?)`)
      .run(talentId, 'Privacy Subject objective', 'Privacy Talent notes', 'privacy.target@example.com result', createdAt, createdAt);
    app.db.prepare(`INSERT INTO delivery_projects (id, name, talent_id, description, created_at, updated_at)
      VALUES ('PROJECT-ANON-PRIVACY', 'Privacy Talent project', ?, 'Privacy Subject delivery', ?, ?)`)
      .run(talentId, createdAt, createdAt);
    assert.equal((await app.json('PATCH', `/api/admin/users/${targetId}`, { cookie: admin, body: { name: 'Privacy Subject', talentId } })).status, 200);
    app.db.prepare(`INSERT INTO entity_comments (id, entity_type, entity_id, user_id, user_name, body, mentions, edited, created_at, updated_at)
      VALUES (?, 'opportunity', 'OP-ANON-PRIVACY', ?, ?, ?, ?, 0, ?, ?)`)
      .run('COMMENT-ANON-PRIVACY', targetId, 'Privacy Subject', 'Privacy Subject (privacy.target@example.com) linked to PRIVACY TALENT; repeated: privacy subject. Keep this common substring: privacy.', JSON.stringify([targetId]), createdAt, createdAt);
    app.db.prepare(`INSERT INTO entity_events (entity_type, entity_id, user_id, user_name, action, detail, created_at)
      VALUES ('user', ?, ?, ?, 'updated', ?, ?)`)
      .run(targetId, targetId, 'Privacy Subject', JSON.stringify({ changes: { name: { from: 'privacy-target', to: 'Privacy Subject' }, email: { from: 'privacy.target@example.com' } } }), createdAt);
    app.db.prepare(`INSERT INTO card_events (card_id, user_id, user_name, action, detail, created_at) VALUES (?, ?, ?, 'updated', ?, ?)`)
      .run(snapshotOpportunity.body.opportunity.id, targetId, 'Privacy Subject', 'Privacy Subject privacy.target@example.com', createdAt);
    app.db.prepare(`INSERT INTO record_actions (id, entity_type, entity_id, text, kind, status, user_id, user_name, created_at)
      VALUES ('ACTION-ANON-PRIVACY', 'opportunity', ?, 'Privacy Subject task', 'note', 'note', ?, ?, ?)`)
      .run(snapshotOpportunity.body.opportunity.id, targetId, 'Privacy Subject', createdAt);
    app.db.prepare(`INSERT INTO record_action_comments (id, action_id, user_id, user_name, text, created_at)
      VALUES ('ACTION-COMMENT-ANON-PRIVACY', 'ACTION-ANON-PRIVACY', ?, ?, 'PRIVACY SUBJECT and privacy.target@example.com', ?)`)
      .run(targetId, 'Privacy Subject', createdAt);
    app.db.prepare(`INSERT INTO workspace_links (id, entity_type, entity_id, title, url, created_at, created_by_id, created_by_name)
      VALUES ('LINK-ANON-PRIVACY', 'opportunity', ?, 'Privacy Talent reference', 'https://example.com', ?, ?, ?)`)
      .run(snapshotOpportunity.body.opportunity.id, createdAt, targetId, 'Privacy Subject');
    app.db.prepare(`INSERT INTO notifications (id, user_id, actor_user_id, actor_name, kind, entity_type, entity_id, entity_title, message, created_at)
      VALUES ('NOTIFY-ANON-PRIVACY', ?, ?, ?, 'mention', 'opportunity', ?, 'Privacy Talent opportunity', 'Privacy Subject privacy.target@example.com', ?)`)
      .run(targetId, targetId, 'Privacy Subject', snapshotOpportunity.body.opportunity.id, createdAt);
    const secondSession = await signIn('privacy.target@example.com', 'password123');
    assert.equal(secondSession.status, 200);
    assert.equal(Number(app.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?').get(targetId).count), 2);

    const self = await app.json('POST', `/api/admin/users/${adminId}/anonymize`, { cookie: admin, body: {} });
    assert.equal(self.status, 409);
    assert.equal(self.body.error.code, 'cannot_anonymize_self');
    const anonymized = await app.json('POST', `/api/admin/users/${targetId}/anonymize`, { cookie: admin, body: {} });
    assert.equal(anonymized.status, 200, JSON.stringify(anonymized.body));
    const anonymizedEmail = app.db.prepare('SELECT email FROM users WHERE id = ?').get(targetId).email;
    const repeated = await app.json('POST', `/api/admin/users/${targetId}/anonymize`, { cookie: admin, body: {} });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.alreadyAnonymized, true);
    assert.equal(app.db.prepare('SELECT email FROM users WHERE id = ?').get(targetId).email, anonymizedEmail);

    const account = app.db.prepare('SELECT id, name, email, active, talent_id FROM users WHERE id = ?').get(targetId);
    assert.equal(account.id, targetId);
    assert.equal(account.name, 'Usuario anonimizado');
    assert.doesNotMatch(account.email, /privacy\.target@example\.com/);
    assert.equal(Number(account.active), 0);
    assert.equal(account.talent_id, talentId);
    assert.equal((await app.json('GET', '/api/me', { cookie: target.cookie })).status, 401);
    assert.equal(Number(app.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?').get(targetId).count), 0);
    const anonymizedExport = await app.json('GET', `/api/admin/users/${targetId}/export`, { cookie: admin });
    assert.equal(anonymizedExport.status, 200);
    assert.doesNotMatch(JSON.stringify(anonymizedExport.body), /Privacy Subject|Privacy Talent|privacy\.target@example\.com/i);

    const talent = app.db.prepare('SELECT id, name, first_name, last_name, second_last_name, location, category, profile, level_category, role FROM talents WHERE id = ?').get(talentId);
    assert.equal(talent.id, talentId);
    assert.match(talent.name, /^Persona anonimizada /);
    assert.deepEqual([talent.first_name, talent.last_name, talent.second_last_name, talent.location, talent.category, talent.profile, talent.level_category, talent.role], ['', '', '', '', '', '', '', '']);
    const comment = app.db.prepare('SELECT id, user_id, user_name, body, mentions FROM entity_comments WHERE id = ?').get('COMMENT-ANON-PRIVACY');
    assert.equal(comment.id, 'COMMENT-ANON-PRIVACY');
    assert.equal(comment.user_id, targetId);
    assert.equal(comment.user_name, 'Usuario anonimizado');
    assert.doesNotMatch(comment.body, /Privacy Subject|Privacy Talent|privacy\.target@example\.com/i);
    assert.match(comment.body, /Keep this common substring: privacy\./);
    assert.deepEqual(JSON.parse(comment.mentions), []);
    const historicalSnapshots = [
      app.db.prepare('SELECT user_name, detail FROM card_events WHERE card_id = ? AND user_id = ?').get(snapshotOpportunity.body.opportunity.id, targetId),
      app.db.prepare('SELECT user_name, text FROM record_actions WHERE id = ?').get('ACTION-ANON-PRIVACY'),
      app.db.prepare('SELECT user_name, text FROM record_action_comments WHERE id = ?').get('ACTION-COMMENT-ANON-PRIVACY'),
      app.db.prepare('SELECT created_by_name, title FROM workspace_links WHERE id = ?').get('LINK-ANON-PRIVACY'),
      app.db.prepare('SELECT actor_name, entity_title, message FROM notifications WHERE id = ?').get('NOTIFY-ANON-PRIVACY'),
    ];
    assert.ok(historicalSnapshots.every((row) => !/Privacy Subject|Privacy Talent|privacy\.target@example\.com/i.test(Object.values(row).join(' '))));
    const history = app.db.prepare("SELECT action, detail FROM entity_events WHERE entity_type = 'user' AND entity_id = ?").all(targetId);
    assert.ok(history.some((event) => event.action === 'anonymized'));
    assert.ok(history.every((event) => !/Privacy Subject|privacy\.target@example\.com|privacy-target/i.test(event.detail)));
    const talentRows = [
      app.db.prepare('SELECT certificate, comment, career_level FROM talent_skills WHERE id = ?').get('SKILL-ANON-PRIVACY'),
      app.db.prepare('SELECT task, course_name, evidence, next_step FROM training_plan WHERE id = ?').get('PLAN-ANON-PRIVACY'),
      app.db.prepare('SELECT notes FROM talent_certifications WHERE id = ?').get('CERT-ANON-PRIVACY'),
      app.db.prepare('SELECT objective, notes, result_comment FROM performance_reviews WHERE id = ?').get('REVIEW-ANON-PRIVACY'),
      app.db.prepare('SELECT name, description FROM delivery_projects WHERE id = ?').get('PROJECT-ANON-PRIVACY'),
    ];
    assert.ok(talentRows.every((row) => !/Privacy Subject|Privacy Talent|privacy\.target@example\.com/i.test(Object.values(row).join(' '))));
    assert.equal(app.db.prepare('SELECT talent_id FROM talent_skills WHERE id = ?').get('SKILL-ANON-PRIVACY').talent_id, talentId);
    assert.equal(app.db.prepare('SELECT talent_id FROM assignments WHERE id = ?').get('ASSIGN-ANON-PRIVACY').talent_id, talentId);
    assert.equal(app.db.prepare('SELECT talent_id FROM training_plan WHERE id = ?').get('PLAN-ANON-PRIVACY').talent_id, talentId);
    assert.equal(app.db.prepare('SELECT talent_id FROM talent_certifications WHERE id = ?').get('CERT-ANON-PRIVACY').talent_id, talentId);
    assert.equal(app.db.prepare('SELECT talent_id FROM performance_reviews WHERE id = ?').get('REVIEW-ANON-PRIVACY').talent_id, talentId);
    assert.equal(app.db.prepare('SELECT talent_id FROM delivery_projects WHERE id = ?').get('PROJECT-ANON-PRIVACY').talent_id, talentId);
    assert.deepEqual(app.db.prepare('PRAGMA foreign_key_check').all(), []);

    const standaloneTalentId = 'T-ANON-STANDALONE';
    app.db.prepare('INSERT INTO talents (id, name, first_name, last_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(standaloneTalentId, 'Standalone Person', 'Standalone', 'Person', createdAt, createdAt);
    app.db.prepare(`INSERT INTO talent_skills (id, talent_id, activity_id, comment, created_at, updated_at)
      VALUES ('SKILL-ANON-STANDALONE', ?, 'ACT-ANON-PRIVACY', 'Standalone Person wrote this', ?, ?)`)
      .run(standaloneTalentId, createdAt, createdAt);
    const standalone = await app.json('POST', `/api/admin/talents/${standaloneTalentId}/anonymize`, { cookie: admin, body: {} });
    assert.equal(standalone.status, 200, JSON.stringify(standalone.body));
    const standaloneAgain = await app.json('POST', `/api/admin/talents/${standaloneTalentId}/anonymize`, { cookie: admin, body: {} });
    assert.equal(standaloneAgain.status, 200);
    assert.equal(standaloneAgain.body.alreadyAnonymized, true);
    assert.match(app.db.prepare('SELECT name FROM talents WHERE id = ?').get(standaloneTalentId).name, /^Persona anonimizada /);
    assert.doesNotMatch(app.db.prepare('SELECT comment FROM talent_skills WHERE id = ?').get('SKILL-ANON-STANDALONE').comment, /Standalone Person/i);
  });

  test('anonymization transaction rolls back every scrub when a linked Talent update fails', async () => {
    const target = await activeSession('rollback.subject@example.com', MEMBER_PROFILE_ID);
    const talentId = 'T-ANON-ROLLBACK';
    const createdAt = new Date().toISOString();
    app.db.prepare('INSERT INTO talents (id, name, first_name, last_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(talentId, 'Rollback Subject', 'Rollback', 'Subject', createdAt, createdAt);
    assert.equal((await app.json('PATCH', `/api/admin/users/${target.user.id}`, { cookie: admin, body: { name: 'Rollback Account', talentId } })).status, 200);
    app.db.prepare(`INSERT INTO entity_comments (id, entity_type, entity_id, user_id, user_name, body, mentions, edited, created_at, updated_at)
      VALUES ('COMMENT-ANON-ROLLBACK', 'opportunity', 'OP-ANON-ROLLBACK', ?, ?, ?, '[]', 0, ?, ?)`)
      .run(target.user.id, 'Rollback Account', 'Rollback Subject remains in this comment', createdAt, createdAt);
    app.db.exec(`CREATE TRIGGER fail_anonymization_talent_update BEFORE UPDATE ON talents
      WHEN OLD.id = '${talentId}' BEGIN SELECT RAISE(ABORT, 'forced anonymization failure'); END`);
    try {
      const failed = await app.json('POST', `/api/admin/users/${target.user.id}/anonymize`, { cookie: admin, body: {} });
      assert.equal(failed.status, 500);
      assert.equal(app.db.prepare('SELECT name FROM users WHERE id = ?').get(target.user.id).name, 'Rollback Account');
      assert.equal(app.db.prepare('SELECT name FROM talents WHERE id = ?').get(talentId).name, 'Rollback Subject');
      assert.match(app.db.prepare('SELECT body FROM entity_comments WHERE id = ?').get('COMMENT-ANON-ROLLBACK').body, /Rollback Account|Rollback Subject/);
      assert.equal(Number(app.db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?').get(target.user.id).count), 1);
    } finally {
      app.db.exec('DROP TRIGGER IF EXISTS fail_anonymization_talent_update');
    }
    const retried = await app.json('POST', `/api/admin/users/${target.user.id}/anonymize`, { cookie: admin, body: {} });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
  });

  test('limited accounts retain reads, deny writes, and recover profile permissions when activated', async () => {
    const limitedProfile = await createProfile('Limited test profile', { opportunities: { view: true, edit: true, delete: true }, users: { view: true } });
    const { user, cookie } = await activeSession('limited-account@example.com', limitedProfile.id);
    const opportunity = await app.json('POST', '/api/opportunities', { cookie: admin, body: { title: 'Limited read target', account: 'Grupo Albor', amount: '1000', stage: 'prospecting', tower: 'Data', owner: 'Ana', due: '12 jun', opportunityType: 'staffing' } });
    assert.equal(opportunity.status, 201);
    assert.equal((await app.json('PATCH', `/api/admin/users/${user.id}`, { cookie: admin, body: { limited: true } })).status, 200);
    assert.equal((await app.json('GET', '/api/opportunities', { cookie })).status, 200);
    const denied = await app.json('PATCH', `/api/opportunities/${opportunity.body.opportunity.id}`, { cookie, body: { title: 'Blocked edit' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'account_limited');
    assert.equal((await app.json('POST', '/api/opportunities', { cookie, body: { title: 'Blocked create', account: 'Grupo Albor', amount: '1000', stage: 'prospecting', tower: 'Data', owner: 'Ana', due: '12 jun', opportunityType: 'staffing' } })).body.error.code, 'account_limited');
    assert.equal((await app.json('DELETE', `/api/opportunities/${opportunity.body.opportunity.id}`, { cookie })).body.error.code, 'account_limited');
    const deniedExport = await app.json('GET', `/api/admin/users/${user.id}/export`, { cookie });
    assert.equal(deniedExport.status, 403);
    assert.equal(deniedExport.body.error.code, 'account_limited');
    assert.equal((await app.json('PATCH', `/api/admin/users/${user.id}`, { cookie: admin, body: { limited: false } })).status, 200);
    assert.equal((await app.json('PATCH', `/api/opportunities/${opportunity.body.opportunity.id}`, { cookie, body: { title: 'Allowed after activation' } })).status, 200);
  });

  test('a restricted profile gets 403 on create, delete and on modules it cannot view; Administrador gets 200', async () => {
    const readOnly = await createProfile('Consulta comercial', { opportunities: { view: true }, initiatives: { view: true }, calendar: { view: true } });
    assert.deepEqual(readOnly.permissions.opportunities, { view: true, edit: false, delete: false, export: false });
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
    assert.deepEqual(widened.body.profile.permissions.agreements, { view: true, edit: false, delete: true, export: false });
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
    const selfLimit = await app.json('PATCH', `/api/admin/users/${adminId}`, { cookie: admin, body: { limited: true } });
    assert.equal(selfLimit.status, 409);
    assert.equal(selfLimit.body.error.code, 'last_writable_administrator');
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
