import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, describe, test } from 'node:test';
import { migrateResolutionDate } from './db.js';
import { startTestServer } from './testing.js';
import { ADMIN_PROFILE_ID, fullPermissions, normalizeScopes } from '../src/permissions.js';

const OPPORTUNITY_PAYLOAD = {
  title: 'Modernización de la plataforma de datos',
  account: 'Grupo Albor',
  amount: '185.000 €',
  stage: 'prospecting',
  tower: 'Data',
  owner: 'Lucía Martín',
  due: '12 jun',
  tags: ['Cross-selling', 'Alta prioridad'],
  // Staffing needs no client, so the shared fixture works without creating one.
  opportunityType: 'staffing',
};

/** Sends a request with a raw path so the test can bypass client-side URL normalization. */
function rawGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(
        `GET ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`,
      );
    });

    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
    socket.setTimeout(5000, () => socket.destroy(new Error('raw request timed out')));
  });
}

/**
 * Real time with the year pinned, so the "current fiscal year" service rule is deterministic.
 * Mutate `clock.year` to move the server to another year.
 */
function pinnedYearClock(year) {
  const clock = {
    year,
    now() {
      const date = new Date();
      date.setFullYear(clock.year);
      return date;
    },
  };
  return clock;
}

function statusOf(rawResponse) {
  return Number(rawResponse.split(' ')[1]);
}

describe('CRM API', () => {
  /** @type {Awaited<ReturnType<typeof startTestServer>>} */
  let app;
  /** @type {string} */
  let session;

  before(async () => {
    // The seeded service catalog belongs to 2026, the year new assignments must come from.
    app = await startTestServer({ now: pinnedYearClock(2026).now });
    const first = await app.register({
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      password: 'password123',
    });
    assert.equal(first.status, 201);
    session = first.cookie;
  });

  after(async () => {
    await app.cleanup();
  });

  test('GET /api/health is public and reports ok', async () => {
    const response = await app.json('GET', '/api/health');

    assert.equal(response.status, 200);
    assert.equal(response.body.status, 'ok');
    assert.ok(!Number.isNaN(Date.parse(response.body.time)));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  });

  test('GET /api/version is public and returns the package.json version', async () => {
    const { readFileSync } = await import('node:fs');
    const expected = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    const response = await fetch(`${app.baseUrl}/api/version`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { version: expected });
    const post = await fetch(`${app.baseUrl}/api/version`, { method: 'POST', headers: { origin: app.baseUrl } });
    assert.equal(post.status, 405);
  });

  test('malformed and oversized JSON bodies are rejected with typed errors', async () => {
    const invalid = await fetch(`${app.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ this is not json',
    });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'invalid_json');

    const analysisBody = JSON.stringify({ email: 'a@example.com', password: 'p'.repeat(20000) });
    const oversized = await fetch(`${app.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: analysisBody,
    });
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).error.code, 'payload_too_large');
  });

  test('requests without a session are rejected with 401', async () => {
    const list = await app.json('GET', '/api/opportunities');
    assert.equal(list.status, 401);
    assert.equal(list.body.error.code, 'unauthorized');

    const me = await app.json('GET', '/api/me');
    assert.equal(me.status, 401);
    assert.equal(me.body.error.code, 'unauthorized');
  });

  test('registration rejects a wrong invite code', async () => {
    const response = await app.register({
      email: 'wrong-invite@example.com',
      inviteCode: 'not-the-invite-code',
    });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'invalid_invite_code');
    assert.match(response.body.error.message, /invitación/i);
  });

  test('the first registered user is an admin, every later one a member', async () => {
    const fresh = await startTestServer();
    try {
      const first = await fresh.json('POST', '/api/auth/register', {
        body: {
          email: 'owner@example.com',
          name: 'Owner One',
          password: 'password123',
          inviteCode: fresh.config.inviteCode,
        },
      });

      assert.equal(first.status, 201);
      assert.deepEqual(first.body.user, {
        id: first.body.user.id,
        email: 'owner@example.com',
        name: 'Owner One',
        role: 'admin',
        profile: { id: ADMIN_PROFILE_ID, name: 'Administrador' },
        permissions: fullPermissions(),
        scopes: normalizeScopes({}),
        limited: false,
        mustChangePassword: false,
      });
      assert.match(first.setCookie, /^crm_session=/);
      assert.match(first.setCookie, /; HttpOnly/);
      assert.match(first.setCookie, /; SameSite=Lax/);
      assert.doesNotMatch(first.setCookie, /; Secure/);

      const second = await fresh.json('POST', '/api/auth/register', {
        body: {
          email: 'member@example.com',
          name: 'Member Two',
          password: 'password123',
          inviteCode: fresh.config.inviteCode,
        },
      });

      assert.equal(second.status, 201);
      assert.equal(second.body.user.role, 'member');
    } finally {
      await fresh.cleanup();
    }
  });

  test('members can list but cannot update commercial, project or master records created by the admin', async () => {
    const fresh = await startTestServer();
    try {
      const admin = await fresh.register({ email: 'shared-admin@example.com', name: 'Shared Admin' });
      const member = await fresh.register({ email: 'shared-member@example.com', name: 'Shared Member' });
      assert.equal(admin.status, 201);
      assert.equal(admin.body.user.role, 'admin');
      assert.equal(member.status, 201);
      assert.equal(member.body.user.role, 'member');

      const client = await fresh.json('POST', '/api/clients', {
        body: { name: 'Admin Client', sector: 'Technology' }, cookie: admin.cookie,
      });
      const firstPerson = await fresh.json('POST', '/api/people', {
        body: { name: 'Admin Responsible', email: 'admin-responsible@example.com' }, cookie: admin.cookie,
      });
      const secondPerson = await fresh.json('POST', '/api/people', {
        body: { name: 'Replacement Responsible', email: 'replacement@example.com' }, cookie: admin.cookie,
      });
      const tower = await fresh.json('POST', '/api/towers', {
        body: { name: 'Admin Tower', responsibleId: firstPerson.body.record.id }, cookie: admin.cookie,
      });
      const initiative = await fresh.json('POST', '/api/initiatives', {
        body: {
          title: 'Admin Initiative', clientId: client.body.record.id,
          towerId: tower.body.record.id, ownerId: firstPerson.body.record.id,
        },
        cookie: admin.cookie,
      });
      const opportunity = await fresh.json('POST', '/api/opportunities', {
        body: {
          ...OPPORTUNITY_PAYLOAD,
          title: 'Admin Opportunity',
          clientId: client.body.record.id,
          towerId: tower.body.record.id,
          ownerId: firstPerson.body.record.id,
        },
        cookie: admin.cookie,
      });
      for (const response of [client, firstPerson, secondPerson, tower, initiative, opportunity]) {
        assert.equal(response.status, 201);
      }

      const [clients, towers, people, initiatives, opportunities] = await Promise.all([
        fresh.json('GET', '/api/clients', { cookie: member.cookie }),
        fresh.json('GET', '/api/towers', { cookie: member.cookie }),
        fresh.json('GET', '/api/people', { cookie: member.cookie }),
        fresh.json('GET', '/api/initiatives', { cookie: member.cookie }),
        fresh.json('GET', '/api/opportunities', { cookie: member.cookie }),
      ]);
      for (const response of [clients, towers, people, initiatives, opportunities]) {
        assert.equal(response.status, 200);
      }
      assert.ok(clients.body.records.some((record) => record.id === client.body.record.id));
      assert.ok(towers.body.records.some((record) => record.id === tower.body.record.id));
      assert.ok(people.body.records.some((record) => record.id === firstPerson.body.record.id));
      assert.ok(initiatives.body.initiatives.some((record) => record.id === initiative.body.initiative.id));
      assert.ok(opportunities.body.opportunities.some((record) => record.id === opportunity.body.opportunity.id));

      const updatedClient = await fresh.json('PATCH', `/api/clients/${client.body.record.id}`, {
        body: { name: 'Member Client', sector: 'Finance' }, cookie: member.cookie,
      });
      const updatedTower = await fresh.json('PATCH', `/api/towers/${tower.body.record.id}`, {
        body: { name: 'Member Tower', responsibleId: secondPerson.body.record.id }, cookie: member.cookie,
      });
      const updatedPerson = await fresh.json('PATCH', `/api/people/${firstPerson.body.record.id}`, {
        body: { name: 'Member Responsible', email: 'member-responsible@example.com' }, cookie: member.cookie,
      });
      const updatedInitiative = await fresh.json('PATCH', `/api/initiatives/${initiative.body.initiative.id}`, {
        body: { title: 'Member Initiative' }, cookie: member.cookie,
      });
      const updatedOpportunity = await fresh.json('PATCH', `/api/opportunities/${opportunity.body.opportunity.id}`, {
        body: { title: 'Member Opportunity' }, cookie: member.cookie,
      });
      for (const response of [updatedClient, updatedTower, updatedPerson, updatedInitiative, updatedOpportunity]) {
        assert.equal(response.status, 403);
      }

      const [updatedClients, updatedTowers, updatedPeople, updatedInitiatives, updatedOpportunities] = await Promise.all([
        fresh.json('GET', '/api/clients', { cookie: member.cookie }),
        fresh.json('GET', '/api/towers', { cookie: member.cookie }),
        fresh.json('GET', '/api/people', { cookie: member.cookie }),
        fresh.json('GET', '/api/initiatives', { cookie: member.cookie }),
        fresh.json('GET', '/api/opportunities', { cookie: member.cookie }),
      ]);
      const savedClient = updatedClients.body.records.find((record) => record.id === client.body.record.id);
      assert.equal(savedClient.name, 'Admin Client');
      assert.equal(savedClient.sector, 'Technology');
      const savedTower = updatedTowers.body.records.find((record) => record.id === tower.body.record.id);
      assert.equal(savedTower.name, 'Admin Tower');
      assert.equal(savedTower.responsibleId, firstPerson.body.record.id);
      assert.equal(savedTower.responsibleName, 'Admin Responsible');
      const savedPerson = updatedPeople.body.records.find((record) => record.id === firstPerson.body.record.id);
      assert.equal(savedPerson.name, 'Admin Responsible');
      assert.equal(savedPerson.email, 'admin-responsible@example.com');
      assert.equal(updatedInitiatives.body.initiatives.find((record) => record.id === initiative.body.initiative.id).title, 'Admin Initiative');
      assert.equal(updatedOpportunities.body.opportunities.find((record) => record.id === opportunity.body.opportunity.id).title, 'Admin Opportunity');
    } finally {
      await fresh.cleanup();
    }
  });

  test('registration is closed when INVITE_CODE is not configured', async () => {
    const closed = await startTestServer({ inviteCode: '' });
    try {
      const response = await closed.register({ email: 'nobody@example.com' });

      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'registration_disabled');
      assert.match(response.body.error.message, /registro está deshabilitado/i);
    } finally {
      await closed.cleanup();
    }
  });

  test('a duplicate email is rejected with 409 regardless of case', async () => {
    const response = await app.register({ email: 'ADA@example.com', name: 'Copy Cat' });

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'email_taken');
    assert.match(response.body.error.message, /Ya existe una cuenta/i);
  });

  test('registration validates the payload', async () => {
    const badEmail = await app.register({ email: 'not-an-email' });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.body.error.code, 'validation_error');

    const badName = await app.register({ email: 'blank-name@example.com', name: '   ' });
    assert.equal(badName.status, 400);

    const shortPassword = await app.register({ email: 'short-password@example.com', password: 'short' });
    assert.equal(shortPassword.status, 400);
    assert.match(shortPassword.body.error.message, /al menos 8 caracteres/i);

    const hugePassword = await app.register({
      email: 'huge-password@example.com',
      password: 'a'.repeat(201),
    });
    assert.equal(hugePassword.status, 400);
    assert.match(hugePassword.body.error.message, /200 caracteres/i);
  });

  test('login failures do not reveal whether the email exists', async () => {
    const wrongPassword = await app.login({ email: 'owner@example.com', password: 'wrong-password' });
    const unknownEmail = await app.login({ email: 'ghost@example.com', password: 'wrong-password' });

    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownEmail.status, 401);
    assert.equal(wrongPassword.body.error.code, 'invalid_credentials');
    assert.equal(unknownEmail.body.error.code, 'invalid_credentials');
    assert.equal(wrongPassword.body.error.message, unknownEmail.body.error.message);
    assert.equal(wrongPassword.setCookie, null);
    assert.equal(unknownEmail.setCookie, null);
  });

  test('login sets an HttpOnly session cookie and /api/me returns the caller', async () => {
    const response = await app.login({ email: 'ada@example.com', password: 'password123' });

    assert.equal(response.status, 200);
    assert.match(response.setCookie, /^crm_session=/);
    assert.match(response.setCookie, /; HttpOnly/);
    assert.match(response.setCookie, /; SameSite=Lax/);
    assert.match(response.setCookie, /; Path=\//);
    assert.match(response.setCookie, /; Max-Age=604800/);
    assert.doesNotMatch(response.setCookie, /; Secure/);
    assert.deepEqual(response.body.user, {
      id: response.body.user.id,
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      role: 'admin',
      profile: { id: ADMIN_PROFILE_ID, name: 'Administrador' },
      permissions: fullPermissions(),
      scopes: normalizeScopes({}),
      limited: false,
      mustChangePassword: false,
    });

    const me = await app.json('GET', '/api/me', { cookie: response.cookie });
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.user, response.body.user);

    const activity = await app.json('POST', '/api/auth/activity', { cookie: response.cookie });
    assert.equal(activity.status, 204);
    assert.match(activity.setCookie, /; Max-Age=604800/);
    assert.equal((await app.json('POST', '/api/auth/activity')).status, 401);

    session = response.cookie;
  });

  test('a cookie with a forged signature is rejected', async () => {
    const response = await app.login({ email: 'ada@example.com', password: 'password123' });
    const [name, value] = response.cookie.split('=');
    const separator = value.lastIndexOf('.');
    const forged = `${value.slice(0, separator + 1)}${'A'.repeat(value.length - separator - 1)}`;

    const me = await app.json('GET', '/api/me', { cookie: `${name}=${forged}` });
    assert.equal(me.status, 401);
    assert.equal(me.body.error.code, 'unauthorized');
  });

  test('a mutating request with a foreign Origin is rejected', async () => {
    const response = await app.json('POST', '/api/opportunities', {
      body: OPPORTUNITY_PAYLOAD,
      cookie: session,
      origin: 'https://evil.example',
    });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'origin_mismatch');

    const sameOrigin = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Origen correcto' },
      cookie: session,
      origin: app.baseUrl,
    });
    assert.equal(sameOrigin.status, 201);
  });

  test('creating an opportunity stores the row and exactly one created event', async () => {
    const response = await app.json('POST', '/api/opportunities', {
      body: OPPORTUNITY_PAYLOAD,
      cookie: session,
    });

    assert.equal(response.status, 201);
    const opportunity = response.body.opportunity;
    assert.match(opportunity.id, /^OP-\d{6}$/);
    assert.equal(opportunity.title, OPPORTUNITY_PAYLOAD.title);
    assert.equal(opportunity.stage, 'prospecting');
    assert.deepEqual(opportunity.tags, ['Cross-selling', 'Alta prioridad']);

    const events = await app.json('GET', `/api/opportunities/${opportunity.id}/events`, {
      cookie: session,
    });
    assert.equal(events.status, 200);
    assert.equal(events.body.events.length, 1);
    assert.equal(events.body.events[0].action, 'created');
    assert.equal(events.body.events[0].userName, 'Ada Lovelace');
    assert.deepEqual(events.body.events[0].detail, {});
  });

  test('creating an opportunity validates required fields and the stage', async () => {
    const missingTitle = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: '' },
      cookie: session,
    });
    assert.equal(missingTitle.status, 400);
    assert.equal(missingTitle.body.error.code, 'validation_error');

    const badStage = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, stage: 'archived' },
      cookie: session,
    });
    assert.equal(badStage.status, 400);
    assert.equal(badStage.body.error.code, 'validation_error');
    assert.match(badStage.body.error.message, /etapa/i);
    const removedStage = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, stage: 'analysis' }, cookie: session,
    });
    assert.equal(removedStage.status, 400);
  });

  test('validation errors name the offending field so the UI can mark it', async () => {
    const missingTitle = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: '' }, cookie: session });
    assert.equal(missingTitle.status, 400);
    assert.equal(missingTitle.body.error.field, 'title');
    const missingType = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, opportunityType: '' }, cookie: session });
    assert.equal(missingType.body.error.field, 'opportunityType');
    assert.match(missingType.body.error.message, /tipo de oportunidad es obligatorio/);
    const missingAmount = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, amount: '' }, cookie: session });
    assert.equal(missingAmount.body.error.field, 'amount');
    const badQa = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, qaPercent: 140 }, cookie: session });
    assert.equal(badQa.body.error.field, 'qaPercent');
    const noOutcome = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, stage: 'result' }, cookie: session });
    assert.equal(noOutcome.body.error.field, 'outcome');
    const noReason = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, stage: 'result', outcome: 'lost', resolutionDate: '2026-01-31' }, cookie: session });
    assert.equal(noReason.body.error.field, 'closureReason');
    const noInitiative = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, origin: 'Iniciativa interna' }, cookie: session });
    assert.equal(noInitiative.body.error.field, 'initiativeId');
    const towerWithoutResponsible = await app.json('POST', '/api/towers', { body: { name: 'Tower sin responsable (campo)' }, cookie: session });
    assert.equal(towerWithoutResponsible.body.error.field, 'responsibleId');
    const emptyAgreement = await app.json('POST', '/api/agreements', { body: { title: '  ' }, cookie: session });
    assert.equal(emptyAgreement.status, 400);
    assert.equal(emptyAgreement.body.error.field, 'title');
    const badStage = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, stage: 'archived' }, cookie: session });
    assert.equal(Object.hasOwn(badStage.body.error, 'field'), false);
  });

  test('master records can be created, linked and deactivated without deleting references', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente maestro', sector: 'Tecnología' }, cookie: session });
    const person = await app.json('POST', '/api/people', { body: { name: 'Responsable QE', email: 'qe@example.com' }, cookie: session });
    const tower = await app.json('POST', '/api/towers', { body: { name: 'QE Platform', responsibleId: person.body.record.id }, cookie: session });
    assert.equal(client.status, 201);
    assert.equal(tower.status, 201);
    assert.equal(person.status, 201);

    const linked = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, clientId: client.body.record.id, towerId: tower.body.record.id, ownerId: person.body.record.id, bidManagerId: person.body.record.id, number: 'EXT-123', qaPercent: 35 },
      cookie: session,
    });
    assert.equal(linked.status, 201);
    assert.equal(linked.body.opportunity.number, 'EXT-123');
    assert.equal(linked.body.opportunity.clientId, client.body.record.id);
    assert.equal(linked.body.opportunity.qaPercent, 35);

    const blockedTowerDelete = await app.json('DELETE', `/api/towers/${tower.body.record.id}`, { cookie: session });
    assert.equal(blockedTowerDelete.status, 409);
    assert.equal(blockedTowerDelete.body.error.code, 'tower_in_use');
    assert.match(blockedTowerDelete.body.error.message, /No se puede eliminar la tower «QE Platform»: tiene vínculos con 1 oportunidad./);
    assert.ok(app.db.prepare('SELECT id FROM towers WHERE id = ?').get(tower.body.record.id));

    const deactivate = await app.json('PATCH', `/api/clients/${client.body.record.id}`, { body: { active: false }, cookie: session });
    assert.equal(deactivate.status, 200);
    assert.equal(deactivate.body.record.active, false);
    const stillLinked = await app.json('GET', '/api/opportunities', { cookie: session });
    assert.equal(stillLinked.body.opportunities.find((item) => item.id === linked.body.opportunity.id).clientId, client.body.record.id);
    const inactiveLink = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, clientId: client.body.record.id }, cookie: session,
    });
    assert.equal(inactiveLink.status, 400);
  });

  test('towers require and can change a responsible, hide lifecycle status, and delete only when unreferenced', async () => {
    const firstPerson = await app.json('POST', '/api/people', { body: { name: 'Tower Owner One' }, cookie: session });
    const secondPerson = await app.json('POST', '/api/people', { body: { name: 'Tower Owner Two' }, cookie: session });
    const missingResponsible = await app.json('POST', '/api/towers', { body: { name: 'Tower sin responsable' }, cookie: session });
    assert.equal(missingResponsible.status, 400);
    assert.equal(missingResponsible.body.error.code, 'validation_error');

    const created = await app.json('POST', '/api/towers', { body: { name: 'Tower administrable', responsibleId: firstPerson.body.record.id }, cookie: session });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.responsibleId, firstPerson.body.record.id);
    assert.equal(created.body.record.responsibleName, 'Tower Owner One');
    assert.equal(Object.hasOwn(created.body.record, 'active'), false);

    const changed = await app.json('PATCH', `/api/towers/${created.body.record.id}`, { body: { responsibleId: secondPerson.body.record.id }, cookie: session });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.record.responsibleId, secondPerson.body.record.id);
    assert.equal(changed.body.record.responsibleName, 'Tower Owner Two');

    const lifecycleChange = await app.json('PATCH', `/api/towers/${created.body.record.id}`, { body: { active: false }, cookie: session });
    assert.equal(lifecycleChange.status, 400);
    assert.match(lifecycleChange.body.error.message, /no tienen estado activo o inactivo/i);

    const deleted = await app.json('DELETE', `/api/towers/${created.body.record.id}`, { cookie: session });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.deleted, true);
    assert.equal(app.db.prepare('SELECT id FROM towers WHERE id = ?').get(created.body.record.id), undefined);

    const legacyInactive = await app.json('POST', '/api/towers', { body: { name: 'Tower legacy inactiva', responsibleId: firstPerson.body.record.id }, cookie: session });
    app.db.prepare("UPDATE towers SET status = 'inactive' WHERE id = ?").run(legacyInactive.body.record.id);
    const listedTowers = await app.json('GET', '/api/towers', { cookie: session });
    const inactiveRecord = listedTowers.body.records.find((tower) => tower.id === legacyInactive.body.record.id);
    assert.equal(Object.hasOwn(inactiveRecord, 'active'), false);
    const linkedLegacyTower = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, towerId: legacyInactive.body.record.id }, cookie: session });
    assert.equal(linkedLegacyTower.status, 201);
    const blockedLegacyDelete = await app.json('DELETE', `/api/towers/${legacyInactive.body.record.id}`, { cookie: session });
    assert.equal(blockedLegacyDelete.status, 409);

    const initiativeTower = await app.json('POST', '/api/towers', { body: { name: 'Tower ya no vinculada a iniciativa', responsibleId: firstPerson.body.record.id }, cookie: session });
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa sin tower', towerId: initiativeTower.body.record.id }, cookie: session });
    assert.equal(initiative.status, 201);
    assert.equal(initiative.body.initiative.towerId, '');
    const noLongerBlocked = await app.json('DELETE', `/api/towers/${initiativeTower.body.record.id}`, { cookie: session });
    assert.equal(noLongerBlocked.status, 200);
  });

  test('services and LoB catalogs expose shared CRUD, unique names, and deactivation guards', async () => {
    const services = await app.json('GET', '/api/services', { cookie: session });
    assert.equal(services.status, 200);
    assert.equal(services.body.records.length, 9);
    assert.ok(services.body.records.some((service) => service.name === 'QA Automation' && service.active));

    const createdService = await app.json('POST', '/api/services', { body: { name: 'Service Discovery', description: 'Exploración inicial' }, cookie: session });
    assert.equal(createdService.status, 201);
    assert.equal(createdService.body.record.description, 'Exploración inicial');
    const duplicateService = await app.json('POST', '/api/services', { body: { name: 'service discovery' }, cookie: session });
    assert.equal(duplicateService.status, 409);
    assert.equal(duplicateService.body.error.code, 'duplicate_record');
    const deactivatedService = await app.json('PATCH', `/api/services/${createdService.body.record.id}`, { body: { active: false }, cookie: session });
    assert.equal(deactivatedService.status, 200);
    assert.equal(deactivatedService.body.record.active, false);
    const reactivatedService = await app.json('PATCH', `/api/services/${createdService.body.record.id}`, { body: { active: true }, cookie: session });
    assert.equal(reactivatedService.body.record.active, true);

    const lob = await app.json('POST', '/api/lobs', { body: { name: 'Quality Engineering', description: 'LoB de QE' }, cookie: session });
    assert.equal(lob.status, 201);
    assert.equal(lob.body.record.active, true);
    const duplicateLob = await app.json('POST', '/api/lobs', { body: { name: 'quality engineering' }, cookie: session });
    assert.equal(duplicateLob.status, 409);

    const person = await app.json('POST', '/api/people', { body: { name: 'LoB Tower Owner' }, cookie: session });
    const tower = await app.json('POST', '/api/towers', { body: { name: 'Tower con LoB', responsibleId: person.body.record.id, lobId: lob.body.record.id }, cookie: session });
    assert.equal(tower.status, 201);
    assert.equal(tower.body.record.lobId, lob.body.record.id);
    assert.equal(tower.body.record.lobName, 'Quality Engineering');

    const blockedLobDeactivation = await app.json('PATCH', `/api/lobs/${lob.body.record.id}`, { body: { active: false }, cookie: session });
    assert.equal(blockedLobDeactivation.status, 409);
    assert.equal(blockedLobDeactivation.body.error.code, 'lob_in_use');
    const blockedLobDelete = await app.json('DELETE', `/api/lobs/${lob.body.record.id}`, { cookie: session });
    assert.equal(blockedLobDelete.status, 409);

    const clearedTower = await app.json('PATCH', `/api/towers/${tower.body.record.id}`, { body: { lobId: '' }, cookie: session });
    assert.equal(clearedTower.status, 200);
    assert.equal(clearedTower.body.record.lobId, '');
    const deactivatedLob = await app.json('PATCH', `/api/lobs/${lob.body.record.id}`, { body: { active: false }, cookie: session });
    assert.equal(deactivatedLob.status, 200);
    assert.equal(deactivatedLob.body.record.active, false);
    const listedLobs = await app.json('GET', '/api/lobs', { cookie: session });
    assert.equal(listedLobs.body.records.find((item) => item.id === lob.body.record.id).active, false);
    const deletedLob = await app.json('DELETE', `/api/lobs/${lob.body.record.id}`, { cookie: session });
    assert.equal(deletedLob.status, 200);
    assert.equal(deletedLob.body.deleted, true);
    assert.equal(app.db.prepare('SELECT id FROM lobs WHERE id = ?').get(lob.body.record.id), undefined);
  });

  test('opportunity display fields use linked master names and retain legacy fallbacks', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente vinculado' }, cookie: session });
    const owner = await app.json('POST', '/api/people', { body: { name: 'Responsable vinculado' }, cookie: session });
    const replacementClient = await app.json('POST', '/api/clients', { body: { name: 'Cliente actualizado' }, cookie: session });
    const replacementOwner = await app.json('POST', '/api/people', { body: { name: 'Responsable actualizado' }, cookie: session });
    const tower = await app.json('POST', '/api/towers', { body: { name: 'Tower vinculada', responsibleId: owner.body.record.id }, cookie: session });
    const replacementTower = await app.json('POST', '/api/towers', { body: { name: 'Tower actualizada', responsibleId: replacementOwner.body.record.id }, cookie: session });

    const linked = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, account: '', tower: '', owner: '', clientId: client.body.record.id, towerId: tower.body.record.id, ownerId: owner.body.record.id },
      cookie: session,
    });
    assert.equal(linked.status, 201);
    assert.deepEqual({ ...app.db.prepare('SELECT account, tower, owner FROM opportunities WHERE id = ?').get(linked.body.opportunity.id) }, { account: '', tower: '', owner: '' });
    assert.equal(linked.body.opportunity.account, 'Cliente vinculado');
    assert.equal(linked.body.opportunity.tower, 'Tower vinculada');
    assert.equal(linked.body.opportunity.owner, 'Responsable vinculado');

    const updated = await app.json('PATCH', `/api/opportunities/${linked.body.opportunity.id}`, {
      body: { clientId: replacementClient.body.record.id, towerId: replacementTower.body.record.id, ownerId: replacementOwner.body.record.id },
      cookie: session,
    });
    assert.equal(updated.body.opportunity.account, 'Cliente actualizado');
    assert.equal(updated.body.opportunity.tower, 'Tower actualizada');
    assert.equal(updated.body.opportunity.owner, 'Responsable actualizado');

    const listed = await app.json('GET', '/api/opportunities', { cookie: session });
    const row = listed.body.opportunities.find((item) => item.id === linked.body.opportunity.id);
    assert.equal(row.account, 'Cliente actualizado');
    assert.equal(row.tower, 'Tower actualizada');
    assert.equal(row.owner, 'Responsable actualizado');

    const legacy = await app.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie: session });
    assert.equal(legacy.body.opportunity.account, OPPORTUNITY_PAYLOAD.account);
    assert.equal(legacy.body.opportunity.tower, OPPORTUNITY_PAYLOAD.tower);
    assert.equal(legacy.body.opportunity.owner, OPPORTUNITY_PAYLOAD.owner);
  });

  test('opportunities persist multi-value relations, commercial fields, and weighted amounts', async () => {
    const firstOwner = await app.json('POST', '/api/people', { body: { name: 'Tower Owner Multi One' }, cookie: session });
    const secondOwner = await app.json('POST', '/api/people', { body: { name: 'Tower Owner Multi Two' }, cookie: session });
    const towerA = await app.json('POST', '/api/towers', { body: { name: 'Tower multi A', responsibleId: firstOwner.body.record.id }, cookie: session });
    const towerB = await app.json('POST', '/api/towers', { body: { name: 'Tower multi B', responsibleId: secondOwner.body.record.id }, cookie: session });
    const lobA = await app.json('POST', '/api/lobs', { body: { name: 'LoB multi A' }, cookie: session });
    const lobB = await app.json('POST', '/api/lobs', { body: { name: 'LoB multi B' }, cookie: session });
    const services = await app.json('GET', '/api/services', { cookie: session });
    const serviceA = services.body.records.find((item) => item.name === 'QA Automation');
    const serviceB = services.body.records.find((item) => item.name === 'API Testing');

    const created = await app.json('POST', '/api/opportunities', {
      body: {
        title: 'Oportunidad multi',
        account: 'Cliente multi',
        tower: 'Tower multi',
        owner: 'Responsable multi',
        amount: '10000',
        stage: 'contacted',
        opportunityType: 'staffing',
        towerIds: [towerA.body.record.id, towerB.body.record.id, towerA.body.record.id],
        lobIds: [lobA.body.record.id, lobB.body.record.id],
        serviceIds: [serviceA.id, serviceB.id],
        probability: 40,
        resolutionDate: '2026-12-31',
        nextMilestone: 'Enviar propuesta',
        nextMilestoneDate: '2026-11-30',
        need: 'Cubrir QA del core',
        origin: 'Prospección directa',
        qaPercent: 50,
        pep: 'PEP-42',
        links: [
          { title: 'Enlace Workspace 1', url: 'https://workspaces.example/one' },
          { title: 'Enlace Workspace 2', url: 'https://workspaces.example/two' },
        ],
      },
      cookie: session,
    });
    assert.equal(created.status, 201);
    const opportunity = created.body.opportunity;
    assert.equal(opportunity.stage, 'contacted');
    assert.equal(opportunity.origin, 'Prospección directa');
    assert.equal(opportunity.probability, 40);
    assert.deepEqual(opportunity.towers.map((item) => item.id).sort(), [towerA.body.record.id, towerB.body.record.id].sort());
    assert.deepEqual(opportunity.lobs.map((item) => item.id).sort(), [lobA.body.record.id, lobB.body.record.id].sort());
    assert.equal(opportunity.services.length, 2);
    assert.equal(opportunity.links.length, 2);
    assert.equal(opportunity.weightedAmount, 2000);
    assert.equal(opportunity.qaWeightedAmount, 5000);
    assert.equal(opportunity.resolutionDate, '2026-12-31');
    assert.equal(opportunity.nextMilestone, 'Enviar propuesta');
    assert.equal(opportunity.pep, 'PEP-42');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM opportunity_towers WHERE opportunity_id = ?').get(opportunity.id).count, 2);

    const withoutProbability = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Sin probabilidad', amount: '1000' },
      cookie: session,
    });
    assert.equal(withoutProbability.body.opportunity.probability, null);
    assert.equal(withoutProbability.body.opportunity.weightedAmount, null);
    assert.deepEqual(withoutProbability.body.opportunity.lobs, []);

    const updated = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, {
      body: { towerIds: [towerB.body.record.id], lobIds: [lobA.body.record.id], serviceIds: [serviceA.id], links: [{ title: 'Solo uno', url: 'https://workspaces.example/one' }] },
      cookie: session,
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.opportunity.towers.map((item) => item.id), [towerB.body.record.id]);
    assert.deepEqual(updated.body.opportunity.lobs.map((item) => item.id), [lobA.body.record.id]);
    assert.equal(updated.body.opportunity.services.length, 1);
    assert.equal(updated.body.opportunity.links.length, 1);
  });

  test('opportunity type is required and validated on create', async () => {
    const { opportunityType: _omitted, ...withoutType } = OPPORTUNITY_PAYLOAD;
    const missing = await app.json('POST', '/api/opportunities', { body: withoutType, cookie: session });
    assert.equal(missing.status, 400);
    assert.match(missing.body.error.message, /tipo de oportunidad es obligatorio/i);
    const empty = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, opportunityType: '' }, cookie: session });
    assert.equal(empty.status, 400);
    const invalid = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, opportunityType: 'Pliego' }, cookie: session });
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.error.message, /Pliego, Oferta o Dotación de personal/);

    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente de pliego' }, cookie: session });
    const created = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, opportunityType: 'tender', clientId: client.body.record.id }, cookie: session });
    assert.equal(created.status, 201);
    assert.equal(created.body.opportunity.opportunityType, 'tender');
    assert.equal(app.db.prepare('SELECT opportunity_type FROM opportunities WHERE id = ?').get(created.body.opportunity.id).opportunity_type, 'tender');
    const listed = await app.json('GET', '/api/opportunities', { cookie: session });
    assert.equal(listed.body.opportunities.find((item) => item.id === created.body.opportunity.id).opportunityType, 'tender');
  });

  test('client is required for Pliego and Oferta but optional for Staffing', async () => {
    for (const opportunityType of ['tender', 'offer']) {
      const missing = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, opportunityType, clientId: '' }, cookie: session });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.error.field, 'clientId');
      assert.match(missing.body.error.message, /cliente/i);
    }
    const staffing = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, account: 'Solicitud de Staffing', opportunityType: 'staffing' }, cookie: session });
    assert.equal(staffing.status, 201);
    assert.equal(staffing.body.opportunity.clientId, '');
    const id = staffing.body.opportunity.id;

    // Switching a client-less staffing record to Oferta needs a client in the same PATCH.
    const toOffer = await app.json('PATCH', `/api/opportunities/${id}`, { body: { opportunityType: 'offer' }, cookie: session });
    assert.equal(toOffer.status, 400);
    assert.equal(toOffer.body.error.field, 'clientId');
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente de oferta' }, cookie: session });
    const withClient = await app.json('PATCH', `/api/opportunities/${id}`, { body: { opportunityType: 'offer', clientId: client.body.record.id }, cookie: session });
    assert.equal(withClient.status, 200);
    assert.equal(withClient.body.opportunity.opportunityType, 'offer');
    const clearClient = await app.json('PATCH', `/api/opportunities/${id}`, { body: { clientId: '' }, cookie: session });
    assert.equal(clearClient.status, 400);
    assert.equal(clearClient.body.error.field, 'clientId');

    // Legacy rows without a type and without a client stay editable.
    app.db.prepare('UPDATE opportunities SET opportunity_type = NULL, client_id = NULL WHERE id = ?').run(id);
    const legacy = await app.json('PATCH', `/api/opportunities/${id}`, { body: { title: 'Legado sin cliente' }, cookie: session });
    assert.equal(legacy.status, 200);
  });

  test('next action date is optional, validated, persisted and audited separately from the milestone', async () => {
    const created = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, nextActionDate: '2026-12-01', nextMilestoneDate: '2026-12-20' }, cookie: session });
    assert.equal(created.status, 201);
    assert.equal(created.body.opportunity.nextActionDate, '2026-12-01');
    assert.equal(created.body.opportunity.nextMilestoneDate, '2026-12-20');
    const id = created.body.opportunity.id;
    assert.equal(app.db.prepare('SELECT next_action_date FROM opportunities WHERE id = ?').get(id).next_action_date, '2026-12-01');
    const milestoneEdit = await app.json('PATCH', `/api/opportunities/${id}`, { body: { nextMilestone: 'Aprobación', nextMilestoneDate: '2026-12-25' }, cookie: session });
    assert.equal(milestoneEdit.body.opportunity.nextMilestoneDate, '2026-12-25');
    assert.equal(app.db.prepare('SELECT next_milestone_date FROM opportunities WHERE id = ?').get(id).next_milestone_date, '2026-12-25');
    const milestoneClear = await app.json('PATCH', `/api/opportunities/${id}`, { body: { nextMilestoneDate: '' }, cookie: session });
    assert.equal(milestoneClear.body.opportunity.nextMilestoneDate, '');

    const invalid = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, nextActionDate: '01/12/2026' }, cookie: session });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.field, 'nextActionDate');
    const invalidPatch = await app.json('PATCH', `/api/opportunities/${id}`, { body: { nextActionDate: 'mañana' }, cookie: session });
    assert.equal(invalidPatch.status, 400);

    const patched = await app.json('PATCH', `/api/opportunities/${id}`, { body: { nextActionDate: '2026-12-05' }, cookie: session });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.opportunity.nextActionDate, '2026-12-05');
    assert.ok(patched.body.events.some((event) => event.action === 'updated' && event.detail.fields.includes('next_action_date')));
    const cleared = await app.json('PATCH', `/api/opportunities/${id}`, { body: { nextActionDate: '' }, cookie: session });
    assert.equal(cleared.body.opportunity.nextActionDate, '');
    const plain = await app.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie: session });
    assert.equal(plain.body.opportunity.nextActionDate, '');
  });

  test('opportunity type is optional on PATCH, so legacy records without a type stay editable', async () => {
    const created = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Legacy sin tipo' }, cookie: session });
    const id = created.body.opportunity.id;
    app.db.prepare('UPDATE opportunities SET opportunity_type = NULL WHERE id = ?').run(id);

    const legacyEdit = await app.json('PATCH', `/api/opportunities/${id}`, { body: { title: 'Legacy editada' }, cookie: session });
    assert.equal(legacyEdit.status, 200);
    assert.equal(legacyEdit.body.opportunity.title, 'Legacy editada');
    assert.equal(legacyEdit.body.opportunity.opportunityType, '');

    const invalid = await app.json('PATCH', `/api/opportunities/${id}`, { body: { opportunityType: 'otro' }, cookie: session });
    assert.equal(invalid.status, 400);
    const cleared = await app.json('PATCH', `/api/opportunities/${id}`, { body: { opportunityType: '' }, cookie: session });
    assert.equal(cleared.status, 400);

    const typed = await app.json('PATCH', `/api/opportunities/${id}`, { body: { opportunityType: 'staffing' }, cookie: session });
    assert.equal(typed.status, 200);
    assert.equal(typed.body.opportunity.opportunityType, 'staffing');
    assert.ok(typed.body.events.some((event) => event.action === 'updated' && event.detail.fields.includes('opportunity_type')));
  });

  test('opportunity origin, outcome, resolution date, loss reason, and archived edits are validated', async () => {
    const badOrigin = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, origin: 'Inventado' }, cookie: session });
    assert.equal(badOrigin.status, 400);
    const badProbability = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, probability: 140 }, cookie: session });
    assert.equal(badProbability.status, 400);
    const badLink = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, links: [{ title: 'Malo', url: 'ftp://example.com' }] }, cookie: session });
    assert.equal(badLink.status, 400);

    const resultWithoutOutcome = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, stage: 'result' }, cookie: session });
    assert.equal(resultWithoutOutcome.status, 400);
    const resultWithoutDate = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, stage: 'result', outcome: 'won' }, cookie: session });
    assert.equal(resultWithoutDate.status, 400);
    const lostWithoutReason = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, stage: 'result', outcome: 'lost', resolutionDate: '2026-12-01' },
      cookie: session,
    });
    assert.equal(lostWithoutReason.status, 400);
    const outcomeOutsideResult = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, outcome: 'won' }, cookie: session });
    assert.equal(outcomeOutsideResult.status, 400);

    const won = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, stage: 'result', outcome: 'won', resolutionDate: '2026-12-01', pep: 'PEP-1' },
      cookie: session,
    });
    assert.equal(won.status, 201);
    assert.equal(won.body.opportunity.outcome, 'won');
    const movedBack = await app.json('PATCH', `/api/opportunities/${won.body.opportunity.id}`, { body: { stage: 'proposal' }, cookie: session });
    assert.equal(movedBack.status, 200);
    assert.equal(movedBack.body.opportunity.outcome, '');
    assert.equal(movedBack.body.opportunity.pep, 'PEP-1');

    const archived = await app.json('POST', `/api/opportunities/${won.body.opportunity.id}/archive`, { cookie: session });
    assert.equal(archived.status, 200);
    assert.ok(archived.body.opportunity.archivedAt);
    const blockedEdit = await app.json('PATCH', `/api/opportunities/${won.body.opportunity.id}`, { body: { title: 'No permitido' }, cookie: session });
    assert.equal(blockedEdit.status, 409);
    assert.equal(blockedEdit.body.error.code, 'record_archived');
  });

  test('opportunity dates, classification, reuse and values persist and are edited', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: {
        ...OPPORTUNITY_PAYLOAD,
        title: 'Campos ampliados',
        amount: '100.000',
        deliveryDeadline: '2026-05-10',
        resolutionDate: '2026-06-30',
        startDate: '2026-07-01',
        endDate: '2026-12-31',
        aiScore: '7,25',
        reusable: true,
        reusableReason: '  Plantilla de pruebas reutilizable  ',
        marketScope: 'large',
        contractType: 'am_sda_based',
        serviceType: 'am_service',
        addedValue: '40.000,50',
        servicesAddedValue: 25000,
      },
      cookie: session,
    });
    assert.equal(created.status, 201);
    const opportunity = created.body.opportunity;
    assert.equal(opportunity.deliveryDeadline, '2026-05-10');
    assert.equal(opportunity.resolutionDate, '2026-06-30');
    assert.equal(opportunity.startDate, '2026-07-01');
    assert.equal(opportunity.endDate, '2026-12-31');
    assert.equal(opportunity.aiScore, 7.25);
    assert.equal(opportunity.reusable, true);
    assert.equal(opportunity.reusableReason, 'Plantilla de pruebas reutilizable');
    assert.equal(opportunity.marketScope, 'large');
    assert.equal(opportunity.contractType, 'am_sda_based');
    assert.equal(opportunity.serviceType, 'am_service');
    assert.equal(opportunity.addedValue, '40.000,50 €');
    assert.equal(opportunity.servicesAddedValue, '25.000 €');
    assert.equal(Object.hasOwn(opportunity, 'expectedCloseDate'), false);
    const stored = app.db.prepare('SELECT ai_score, reusable, added_value, services_added_value, expected_close_date FROM opportunities WHERE id = ?').get(opportunity.id);
    assert.deepEqual({ ...stored }, { ai_score: 7.25, reusable: 1, added_value: 40000.5, services_added_value: 25000, expected_close_date: '' });

    // Defaults: everything optional, not reusable.
    const plain = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Sin campos ampliados' }, cookie: session });
    assert.equal(plain.status, 201);
    assert.equal(plain.body.opportunity.aiScore, null);
    assert.equal(plain.body.opportunity.reusable, false);
    assert.equal(plain.body.opportunity.addedValue, '');
    assert.equal(plain.body.opportunity.marketScope, '');

    // Re-sending the same values (as the dialog does) changes nothing.
    const { links, ...columns } = opportunity;
    assert.deepEqual(links, []);
    const resent = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, { body: columns, cookie: session });
    assert.equal(resent.status, 200);
    assert.deepEqual(resent.body.events, []);

    const edited = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, {
      body: { aiScore: 9.5, contractType: 'rfp', serviceType: '', endDate: '2027-01-31' },
      cookie: session,
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.opportunity.aiScore, 9.5);
    assert.equal(edited.body.opportunity.contractType, 'rfp');
    assert.equal(edited.body.opportunity.serviceType, '');
    const fields = edited.body.events.find((event) => event.action === 'updated').detail.fields;
    assert.deepEqual(fields, ['end_date', 'ai_score', 'contract_type', 'service_type']);

    // Unchecking "Reutilizable" clears the reason, even when the client sends it.
    const unchecked = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, { body: { reusable: false, reusableReason: 'Ignorado' }, cookie: session });
    assert.equal(unchecked.status, 200);
    assert.equal(unchecked.body.opportunity.reusable, false);
    assert.equal(unchecked.body.opportunity.reusableReason, '');
    const rechecked = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, { body: { reusable: true }, cookie: session });
    assert.equal(rechecked.status, 400);
    assert.equal(rechecked.body.error.field, 'reusableReason');

    // Lowering the amount below the added value is rejected; clearing the values is allowed.
    const lowered = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, { body: { amount: '30.000' }, cookie: session });
    assert.equal(lowered.status, 400);
    assert.equal(lowered.body.error.field, 'addedValue');
    const cleared = await app.json('PATCH', `/api/opportunities/${opportunity.id}`, { body: { addedValue: '', servicesAddedValue: null, aiScore: '' }, cookie: session });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.opportunity.addedValue, '');
    assert.equal(cleared.body.opportunity.servicesAddedValue, '');
    assert.equal(cleared.body.opportunity.aiScore, null);
  });

  test('opportunity dates, scoring, reuse, selects and values are validated with their field', async () => {
    const rejects = async (patch, field) => {
      const response = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, amount: '1.000', ...patch }, cookie: session });
      assert.equal(response.status, 400, JSON.stringify(patch));
      assert.equal(response.body.error.field, field, JSON.stringify(patch));
    };
    await rejects({ startDate: '2026-05-02', endDate: '2026-05-01' }, 'endDate');
    await rejects({ startDate: '2026-02-31' }, 'startDate');
    await rejects({ deliveryDeadline: '10/05/2026' }, 'deliveryDeadline');
    await rejects({ resolutionDate: '2026-13-01' }, 'resolutionDate');
    await rejects({ aiScore: 0.99 }, 'aiScore');
    await rejects({ aiScore: '10,01' }, 'aiScore');
    await rejects({ aiScore: 'alto' }, 'aiScore');
    await rejects({ reusable: true }, 'reusableReason');
    await rejects({ reusable: true, reusableReason: 'x'.repeat(2001) }, 'reusableReason');
    await rejects({ reusable: 'sí' }, 'reusable');
    await rejects({ marketScope: 'enterprise' }, 'marketScope');
    await rejects({ contractType: 'Licitación' }, 'contractType');
    await rejects({ serviceType: 'support' }, 'serviceType');
    await rejects({ addedValue: '1.000,01' }, 'addedValue');
    await rejects({ addedValue: -1 }, 'addedValue');
    await rejects({ addedValue: '500', servicesAddedValue: '600' }, 'servicesAddedValue');
    await rejects({ servicesAddedValue: -5 }, 'servicesAddedValue');

    const edges = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, amount: '1.000', aiScore: '1', startDate: '2026-05-01', endDate: '2026-05-01', addedValue: '1.000', servicesAddedValue: '1.000', reusable: false, reusableReason: 'Descartado' },
      cookie: session,
    });
    assert.equal(edges.status, 201);
    assert.equal(edges.body.opportunity.aiScore, 1);
    assert.equal(edges.body.opportunity.reusableReason, '');
    const top = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, aiScore: '10.0' }, cookie: session });
    assert.equal(top.status, 201);
    assert.equal(top.body.opportunity.aiScore, 10);
  });

  test('the Resultado stage requires the resolution date; the retired close date is ignored', async () => {
    const closeDateOnly = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, stage: 'result', outcome: 'won', expectedCloseDate: '2026-03-01' },
      cookie: session,
    });
    assert.equal(closeDateOnly.status, 400);
    assert.equal(closeDateOnly.body.error.field, 'resolutionDate');

    const open = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Pendiente de resolución' }, cookie: session });
    const id = open.body.opportunity.id;
    const moved = await app.json('PATCH', `/api/opportunities/${id}`, { body: { stage: 'result', outcome: 'won' }, cookie: session });
    assert.equal(moved.status, 400);
    assert.equal(moved.body.error.field, 'resolutionDate');
    const resolved = await app.json('PATCH', `/api/opportunities/${id}`, { body: { stage: 'result', outcome: 'won', resolutionDate: '2026-03-01' }, cookie: session });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.opportunity.resolutionDate, '2026-03-01');
    const unresolved = await app.json('PATCH', `/api/opportunities/${id}`, { body: { resolutionDate: '' }, cookie: session });
    assert.equal(unresolved.status, 400);
    assert.equal(unresolved.body.error.field, 'resolutionDate');
  });

  test('the resolution date migration fills legacy close dates shown by the API', async () => {
    const created = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Fila heredada' }, cookie: session });
    const kept = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Fila con resolución', resolutionDate: '2026-08-01' }, cookie: session });
    app.db.prepare("UPDATE opportunities SET expected_close_date = '2026-07-15' WHERE id IN (?, ?)").run(created.body.opportunity.id, kept.body.opportunity.id);
    app.db.prepare('DELETE FROM schema_meta WHERE key = ?').run('resolution_date_from_close_v1');
    migrateResolutionDate(app.db);
    migrateResolutionDate(app.db);
    const list = await app.json('GET', '/api/opportunities', { cookie: session });
    const byId = new Map(list.body.opportunities.map((item) => [item.id, item]));
    assert.equal(byId.get(created.body.opportunity.id).resolutionDate, '2026-07-15');
    assert.equal(byId.get(kept.body.opportunity.id).resolutionDate, '2026-08-01');
  });

  test('archiving hides opportunities from the active board and restore preserves data', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Archivable', links: [{ title: 'Doc', url: 'https://example.com/doc' }] },
      cookie: session,
    });
    assert.equal(created.status, 201);
    const id = created.body.opportunity.id;
    const archived = await app.json('POST', `/api/opportunities/${id}/archive`, { cookie: session });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.opportunity.links.length, 1);
    const active = await app.json('GET', '/api/opportunities', { cookie: session });
    assert.equal(active.body.opportunities.some((item) => item.id === id), false);
    const archivedList = await app.json('GET', '/api/opportunities?archived=1', { cookie: session });
    const archivedRow = archivedList.body.opportunities.find((item) => item.id === id);
    assert.ok(archivedRow);
    assert.equal(archivedRow.archivedByName, 'Ada Lovelace');
    const restored = await app.json('POST', `/api/opportunities/${id}/restore`, { cookie: session });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.opportunity.archivedAt, '');
    assert.equal(restored.body.opportunity.links.length, 1);
    const activeAgain = await app.json('GET', '/api/opportunities', { cookie: session });
    assert.equal(activeAgain.body.opportunities.some((item) => item.id === id), true);
  });

  test('opportunities link to an initiative without coupling lifecycles and default the origin', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente iniciativa origen' }, cookie: session });
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa origen', clientId: client.body.record.id }, cookie: session });
    assert.equal(initiative.status, 201);
    const derived = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Derivada', account: '', clientId: client.body.record.id, initiativeId: initiative.body.initiative.id },
      cookie: session,
    });
    assert.equal(derived.status, 201);
    assert.equal(derived.body.opportunity.origin, 'Iniciativa interna');
    assert.equal(derived.body.opportunity.initiativeId, initiative.body.initiative.id);
    assert.equal(derived.body.opportunity.initiativeTitle, 'Iniciativa origen');
    const editable = await app.json('PATCH', `/api/opportunities/${derived.body.opportunity.id}`, { body: { origin: 'Cliente existente' }, cookie: session });
    assert.equal(editable.body.opportunity.origin, 'Cliente existente');
    const missingInitiative = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, initiativeId: 'IN-9999' }, cookie: session });
    assert.equal(missingInitiative.status, 400);
  });

  test('origin Iniciativa interna requires a valid initiative, while untouched legacy rows stay editable', async () => {
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa obligatoria' }, cookie: session });
    const missing = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, origin: 'Iniciativa interna' }, cookie: session });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, 'validation_error');
    const unknown = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, origin: 'Iniciativa interna', initiativeId: 'IN-9999' }, cookie: session });
    assert.equal(unknown.status, 400);
    const linked = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, origin: 'Iniciativa interna', initiativeId: initiative.body.initiative.id },
      cookie: session,
    });
    assert.equal(linked.status, 201);
    assert.equal(linked.body.opportunity.initiativeId, initiative.body.initiative.id);
    const generated = await app.json('GET', '/api/initiatives', { cookie: session });
    const source = generated.body.initiatives.find((item) => item.id === initiative.body.initiative.id);
    assert.ok(source.opportunities.some((item) => item.id === linked.body.opportunity.id));

    // Unlinking while keeping the internal origin is rejected.
    const unlink = await app.json('PATCH', `/api/opportunities/${linked.body.opportunity.id}`, { body: { initiativeId: '' }, cookie: session });
    assert.equal(unlink.status, 400);

    // Legacy row: internal origin without initiative, stored before the rule existed.
    const plain = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Legado' }, cookie: session });
    const legacyId = plain.body.opportunity.id;
    app.db.prepare("UPDATE opportunities SET origin = 'Iniciativa interna', initiative_id = NULL WHERE id = ?").run(legacyId);
    const untouched = await app.json('PATCH', `/api/opportunities/${legacyId}`, { body: { title: 'Legado editado', origin: 'Iniciativa interna', initiativeId: '' }, cookie: session });
    assert.equal(untouched.status, 200);
    assert.equal(untouched.body.opportunity.title, 'Legado editado');
    const stageOnly = await app.json('PATCH', `/api/opportunities/${legacyId}`, { body: { stage: 'contacted' }, cookie: session });
    assert.equal(stageOnly.status, 200);
    const relinked = await app.json('PATCH', `/api/opportunities/${legacyId}`, { body: { initiativeId: initiative.body.initiative.id }, cookie: session });
    assert.equal(relinked.status, 200);
    assert.equal(relinked.body.opportunity.initiativeId, initiative.body.initiative.id);

    // Re-sending the current link stays valid after the initiative is archived.
    const archived = await app.json('POST', `/api/initiatives/${initiative.body.initiative.id}/archive`, { cookie: session });
    assert.equal(archived.status, 200);
    const resend = await app.json('PATCH', `/api/opportunities/${legacyId}`, { body: { title: 'Legado vinculado', origin: 'Iniciativa interna', initiativeId: initiative.body.initiative.id }, cookie: session });
    assert.equal(resend.status, 200);
  });

  test('framework agreements store amount and notes on create and update', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente acuerdo importe' }, cookie: session });
    const defaults = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo sin importe' }, cookie: session });
    assert.equal(defaults.status, 201);
    assert.equal(defaults.body.agreement.amount, 0);
    assert.equal(defaults.body.agreement.notes, '');

    const created = await app.json('POST', '/api/agreements', {
      body: { title: 'Acuerdo con importe', clientId: client.body.record.id, amount: 1250.5, notes: '  Renovación anual  ' },
      cookie: session,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.agreement.amount, 1250.5);
    assert.equal(created.body.agreement.notes, 'Renovación anual');
    assert.equal(created.body.agreement.clientId, client.body.record.id);

    const negative = await app.json('POST', '/api/agreements', { body: { title: 'Negativo', amount: -1 }, cookie: session });
    assert.equal(negative.status, 400);
    assert.equal(negative.body.error.code, 'validation_error');
    const invalid = await app.json('POST', '/api/agreements', { body: { title: 'Inválido', amount: 'abc' }, cookie: session });
    assert.equal(invalid.status, 400);

    const id = created.body.agreement.id;
    const updated = await app.json('PATCH', `/api/agreements/${id}`, { body: { amount: '2.000,75', notes: 'Sin renovación' }, cookie: session });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.agreement.amount, 2000.75);
    assert.equal(updated.body.agreement.notes, 'Sin renovación');
    assert.equal(updated.body.agreement.title, 'Acuerdo con importe');
    assert.equal(updated.body.agreement.clientId, client.body.record.id);

    const zero = await app.json('PATCH', `/api/agreements/${id}`, { body: { amount: 0 }, cookie: session });
    assert.equal(zero.body.agreement.amount, 0);
    const rejected = await app.json('PATCH', `/api/agreements/${id}`, { body: { amount: -5 }, cookie: session });
    assert.equal(rejected.status, 400);
    const unchanged = await app.json('GET', '/api/agreements', { cookie: session });
    assert.equal(unchanged.body.agreements.find((item) => item.id === id).amount, 0);

    assert.equal((await app.json('PATCH', '/api/agreements/missing', { body: { notes: 'x' }, cookie: session })).status, 404);
    assert.equal((await app.json('PATCH', `/api/agreements/${id}`, { body: { notes: 'x' } })).status, 401);
  });

  test('framework agreements own Workspace links: create, replace, validate and delete with the agreement', async () => {
    const created = await app.json('POST', '/api/agreements', {
      body: { title: 'Acuerdo con enlaces', links: [{ title: ' Carpeta ', url: ' https://workspaces.example/a ' }, { title: 'Contrato', url: 'http://intranet.example/c' }] },
      cookie: session,
    });
    assert.equal(created.status, 201);
    const id = created.body.agreement.id;
    assert.deepEqual(created.body.agreement.links.map(({ title, url }) => ({ title, url })), [
      { title: 'Carpeta', url: 'https://workspaces.example/a' },
      { title: 'Contrato', url: 'http://intranet.example/c' },
    ]);
    const listed = await app.json('GET', '/api/agreements', { cookie: session });
    assert.equal(listed.body.agreements.find((item) => item.id === id).links.length, 2);
    const linkRows = () => app.db.prepare("SELECT title, url FROM workspace_links WHERE entity_type = 'agreement' AND entity_id = ? ORDER BY title").all(id).map((row) => ({ ...row }));
    assert.equal(linkRows().length, 2);

    // Unsafe or malformed links are rejected and leave the stored links untouched.
    for (const links of [[{ title: 'Script', url: 'javascript:alert(1)' }], [{ title: '', url: 'https://x.example' }], 'no-list']) {
      const rejected = await app.json('PATCH', `/api/agreements/${id}`, { body: { links }, cookie: session });
      assert.equal(rejected.status, 400);
      assert.equal(rejected.body.error.code, 'validation_error');
    }
    const invalidCreate = await app.json('POST', '/api/agreements', { body: { title: 'Mal enlace', links: [{ title: 'X', url: 'ftp://x.example' }] }, cookie: session });
    assert.equal(invalidCreate.status, 400);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM framework_agreements WHERE title = 'Mal enlace'").get().count, 0);
    assert.equal(linkRows().length, 2);

    // A PATCH without `links` keeps them; sending `links` replaces the whole set and is audited.
    const untouched = await app.json('PATCH', `/api/agreements/${id}`, { body: { notes: 'Sin cambios en enlaces' }, cookie: session });
    assert.equal(untouched.body.agreement.links.length, 2);
    const replaced = await app.json('PATCH', `/api/agreements/${id}`, { body: { links: [{ title: 'Nuevo', url: 'https://workspaces.example/n' }] }, cookie: session });
    assert.equal(replaced.status, 200);
    assert.deepEqual(replaced.body.agreement.links.map((link) => link.title), ['Nuevo']);
    assert.deepEqual(linkRows(), [{ title: 'Nuevo', url: 'https://workspaces.example/n' }]);
    const lastEvent = app.db.prepare("SELECT detail FROM entity_events WHERE entity_type = 'agreement' AND entity_id = ? ORDER BY id DESC LIMIT 1").get(id);
    assert.deepEqual(JSON.parse(lastEvent.detail).fields, ['links']);
    const cleared = await app.json('PATCH', `/api/agreements/${id}`, { body: { links: [] }, cookie: session });
    assert.deepEqual(cleared.body.agreement.links, []);
    await app.json('PATCH', `/api/agreements/${id}`, { body: { links: [{ title: 'Final', url: 'https://workspaces.example/f' }] }, cookie: session });

    // Deleting the agreement removes its links; another record's links survive.
    const other = await app.json('POST', '/api/agreements', { body: { title: 'Otro acuerdo', links: [{ title: 'Otro', url: 'https://workspaces.example/o' }] }, cookie: session });
    const deleted = await app.json('DELETE', `/api/agreements/${id}`, { cookie: session });
    assert.equal(deleted.status, 200);
    assert.equal(linkRows().length, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM workspace_links WHERE entity_id = ?').get(other.body.agreement.id).count, 1);
  });

  test('registry id is optional, trimmed, persisted and audited on agreements and opportunities', async () => {
    const agreement = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo con registro', registryId: '  ERP-2026/001  ' }, cookie: session });
    assert.equal(agreement.status, 201);
    assert.equal(agreement.body.agreement.registryId, 'ERP-2026/001');
    const plain = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo sin registro' }, cookie: session });
    assert.equal(plain.body.agreement.registryId, '');
    const agreementId = agreement.body.agreement.id;
    const updatedAgreement = await app.json('PATCH', `/api/agreements/${agreementId}`, { body: { registryId: 'PORTAL-77' }, cookie: session });
    assert.equal(updatedAgreement.body.agreement.registryId, 'PORTAL-77');
    const agreementEvent = app.db.prepare("SELECT detail FROM entity_events WHERE entity_type = 'agreement' AND entity_id = ? ORDER BY id DESC LIMIT 1").get(agreementId);
    assert.deepEqual(JSON.parse(agreementEvent.detail).fields, ['registry_id']);
    const listed = await app.json('GET', '/api/agreements', { cookie: session });
    assert.equal(listed.body.agreements.find((item) => item.id === agreementId).registryId, 'PORTAL-77');
    // Not unique: two records may share the same external reference.
    const duplicate = await app.json('POST', '/api/agreements', { body: { title: 'Mismo registro', registryId: 'PORTAL-77' }, cookie: session });
    assert.equal(duplicate.status, 201);

    const tooLong = 'R'.repeat(121);
    assert.equal((await app.json('POST', '/api/agreements', { body: { title: 'Largo', registryId: tooLong }, cookie: session })).status, 400);
    assert.equal((await app.json('PATCH', `/api/agreements/${agreementId}`, { body: { registryId: tooLong }, cookie: session })).status, 400);
    assert.equal((await app.json('PATCH', `/api/agreements/${agreementId}`, { body: { registryId: 42 }, cookie: session })).status, 400);
    assert.equal((await app.json('GET', '/api/agreements', { cookie: session })).body.agreements.find((item) => item.id === agreementId).registryId, 'PORTAL-77');

    const opportunity = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, registryId: ' LIC-2026-15 ' }, cookie: session });
    assert.equal(opportunity.status, 201);
    assert.equal(opportunity.body.opportunity.registryId, 'LIC-2026-15');
    const opportunityId = opportunity.body.opportunity.id;
    const withoutRegistry = await app.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie: session });
    assert.equal(withoutRegistry.body.opportunity.registryId, '');
    const patched = await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { registryId: 'LIC-2026-16' }, cookie: session });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.opportunity.registryId, 'LIC-2026-16');
    const events = await app.json('GET', `/api/opportunities/${opportunityId}/events`, { cookie: session });
    assert.ok(events.body.events.some((event) => event.action === 'updated' && event.detail.fields?.includes('registry_id')));
    const cleared = await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { registryId: '' }, cookie: session });
    assert.equal(cleared.body.opportunity.registryId, '');
    assert.equal((await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, registryId: tooLong }, cookie: session })).status, 400);
    assert.equal((await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { registryId: tooLong }, cookie: session })).status, 400);
  });

  test('inactive services cannot be newly assigned but stay on historical links', async () => {
    const services = await app.json('GET', '/api/services', { cookie: session });
    const service = services.body.records.find((item) => item.name === 'Accessibility Testing');
    const created = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, serviceIds: [service.id] }, cookie: session });
    assert.equal(created.status, 201);
    await app.json('PATCH', `/api/services/${service.id}`, { body: { active: false }, cookie: session });
    const blocked = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, serviceIds: [service.id] }, cookie: session });
    assert.equal(blocked.status, 400);
    const listed = await app.json('GET', '/api/opportunities', { cookie: session });
    const row = listed.body.opportunities.find((item) => item.id === created.body.opportunity.id);
    assert.equal(row.services.length, 1);
    assert.equal(row.services[0].status, 'inactive');
    await app.json('PATCH', `/api/services/${service.id}`, { body: { active: true }, cookie: session });
  });

  test('initiative and framework agreement records persist, with notes and action completion', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente iniciativa' }, cookie: session });
    const created = await app.json('POST', '/api/initiatives', {
      body: { title: 'Explorar servicio QE', category: 'Cross-selling', clientId: client.body.record.id, deliveryType: 'Propio' },
      cookie: session,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.initiative.category, 'Cross-selling');
    assert.equal(created.body.initiative.clientName, 'Cliente iniciativa');
    assert.equal(created.body.initiative.stage, 'pending');
    assert.equal(created.body.initiative.deliveryType, 'Propio');
    const list = await app.json('GET', '/api/initiatives', { cookie: session });
    assert.equal(list.body.initiatives.some((item) => item.id === created.body.initiative.id), true);
    const initialEvents = await app.json('GET', `/api/initiatives/${created.body.initiative.id}/events`, { cookie: session });
    assert.equal(initialEvents.body.events[0].userName, 'Ada Lovelace');
    assert.equal(initialEvents.body.events[0].action, 'created');

    const note = await app.json('POST', `/api/initiatives/${created.body.initiative.id}/actions`, { body: { text: 'Alinear alcance', kind: 'note' }, cookie: session });
    const action = await app.json('POST', `/api/initiatives/${created.body.initiative.id}/actions`, { body: { text: 'Preparar reunión' }, cookie: session });
    assert.equal(note.body.action.kind, 'note');
    assert.equal(note.body.action.status, 'note');
    assert.equal(action.body.action.status, 'pending');
    assert.deepEqual(action.body.action.comments, []);
    const comment = await app.json('POST', `/api/actions/${action.body.action.id}/comments`, { body: { text: 'Confirmar disponibilidad' }, cookie: session });
    assert.equal(comment.status, 201);
    assert.equal(comment.body.comment.text, 'Confirmar disponibilidad');
    assert.equal(comment.body.comment.userName, 'Ada Lovelace');
    assert.ok(Number.isFinite(Date.parse(comment.body.comment.createdAt)));
    assert.equal((await app.json('POST', `/api/actions/${action.body.action.id}/comments`, { body: { text: 'Unauthorized' } })).status, 401);
    assert.equal((await app.json('POST', `/api/actions/${note.body.action.id}/comments`, { body: { text: 'No corresponde' }, cookie: session })).status, 404);
    for (const text of ['', '   ', 'x'.repeat(501)]) {
      const invalidComment = await app.json('POST', `/api/actions/${action.body.action.id}/comments`, { body: { text }, cookie: session });
      assert.equal(invalidComment.status, 400);
      assert.equal(invalidComment.body.error.code, 'validation_error');
    }
    const completed = await app.json('PATCH', `/api/actions/${action.body.action.id}`, { body: { status: 'completed' }, cookie: session });
    assert.equal(completed.body.action.status, 'completed');
    const actions = await app.json('GET', `/api/initiatives/${created.body.initiative.id}/actions`, { cookie: session });
    assert.equal(actions.body.actions.length, 2);
    assert.equal(actions.body.actions.find((item) => item.id === action.body.action.id).userName, 'Ada Lovelace');
    assert.equal(actions.body.actions.find((item) => item.id === action.body.action.id).status, 'completed');
    assert.equal(actions.body.actions.find((item) => item.id === note.body.action.id).text, 'Alinear alcance');
    assert.deepEqual(actions.body.actions.find((item) => item.id === action.body.action.id).comments, [comment.body.comment]);
    assert.deepEqual(actions.body.actions.find((item) => item.id === note.body.action.id).comments, []);
    const reopened = await app.json('PATCH', `/api/actions/${action.body.action.id}`, { body: { status: 'pending' }, cookie: session });
    assert.equal(reopened.body.action.status, 'pending');
    assert.equal(reopened.body.action.completedAt, null);
    const audit = await app.json('GET', `/api/initiatives/${created.body.initiative.id}/events`, { cookie: session });
    assert.ok(audit.body.events.some((event) => event.action === 'action_created'));
    assert.ok(audit.body.events.some((event) => event.action === 'action_completed'));
    assert.ok(audit.body.events.some((event) => event.action === 'action_reopened'));
    assert.ok(audit.body.events.some((event) => event.action === 'action_comment_added' && event.detail.commentId === comment.body.comment.id));

    app.db.exec(`CREATE TRIGGER reject_action_comment_event BEFORE INSERT ON entity_events
      WHEN NEW.action = 'action_comment_added' BEGIN SELECT RAISE(ABORT, 'rejected'); END`);
    try {
      const failedComment = await app.json('POST', `/api/actions/${action.body.action.id}/comments`, { body: { text: 'Must roll back' }, cookie: session });
      assert.equal(failedComment.status, 500);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM record_action_comments WHERE action_id = ?').get(action.body.action.id).count, 1);
    } finally {
      app.db.exec('DROP TRIGGER reject_action_comment_event');
    }

    const agreement = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo de soporte', clientId: client.body.record.id, deliveryType: 'Otra LOB' }, cookie: session });
    assert.equal(agreement.status, 201);
    assert.equal(agreement.body.agreement.deliveryType, 'Otra LOB');
    const agreements = await app.json('GET', '/api/agreements', { cookie: session });
    assert.equal(agreements.body.agreements.some((item) => item.id === agreement.body.agreement.id), true);
  });

  test('framework agreements store a next action date and own notes and actions', async () => {
    const created = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo con acciones', nextActionDate: '2026-12-01' }, cookie: session });
    assert.equal(created.status, 201);
    const id = created.body.agreement.id;
    assert.equal(created.body.agreement.nextActionDate, '2026-12-01');
    const invalid = await app.json('PATCH', `/api/agreements/${id}`, { body: { nextActionDate: '2026-02-30' }, cookie: session });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.field, 'nextActionDate');
    const cleared = await app.json('PATCH', `/api/agreements/${id}`, { body: { nextActionDate: '' }, cookie: session });
    assert.equal(cleared.body.agreement.nextActionDate, '');

    const note = await app.json('POST', `/api/agreements/${id}/actions`, { body: { text: 'Contexto', kind: 'note', dueDate: '2026-11-20' }, cookie: session });
    assert.equal(note.status, 201);
    // Notes never carry a due date.
    assert.equal(note.body.action.dueDate, '');
    const action = await app.json('POST', `/api/agreements/${id}/actions`, { body: { text: 'Renovar', dueDate: '2026-11-25' }, cookie: session });
    assert.equal(action.body.action.dueDate, '2026-11-25');
    assert.equal(action.body.nextActionDate, '2026-11-25');
    const list = await app.json('GET', `/api/agreements/${id}/actions`, { cookie: session });
    assert.deepEqual(list.body.actions.map((item) => [item.text, item.dueDate]), [['Renovar', '2026-11-25'], ['Contexto', '']]);
    assert.equal((await app.json('GET', '/api/agreements/AM-999999/actions', { cookie: session })).status, 404);

    const deleted = await app.json('DELETE', `/api/agreements/${id}`, { cookie: session });
    assert.equal(deleted.status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM record_actions WHERE entity_type = ? AND entity_id = ?').get('agreement', id).count, 0);
  });

  test('talents accept an optional second surname and persist AI profile, level category and role', async () => {
    const created = await app.json('POST', '/api/talents', { body: {
      name: 'Pérez, Ana', firstName: 'Ana', lastName: 'Pérez', secondLastName: '', profiles: ['IA'],
      levelCategory: 'L5 Specialist', role: 'QA',
    }, cookie: session });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.secondLastName, '');
    assert.deepEqual(created.body.record.profiles, ['IA']);
    assert.equal(created.body.record.levelCategory, 'L5 Specialist');
    assert.equal(created.body.record.role, 'QA');
    const listed = await app.json('GET', '/api/talents', { cookie: session });
    assert.deepEqual(listed.body.records.find((item) => item.id === created.body.record.id), created.body.record);

    const invalid = await app.json('PATCH', `/api/talents/${created.body.record.id}`, { body: { role: 'Engineer' }, cookie: session });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.field, 'role');
  });

  test('opportunity account, Tower, and Responsable are required on the server', async () => {
    const missingAccount = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, account: '', clientId: '' }, cookie: session });
    assert.equal(missingAccount.status, 400);
    assert.equal(missingAccount.body.error.field, 'account');
    const missingTower = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, tower: '', towerId: '', towerIds: [] }, cookie: session });
    assert.equal(missingTower.status, 400);
    assert.equal(missingTower.body.error.field, 'tower');
    const missingOwner = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, owner: '', ownerId: '' }, cookie: session });
    assert.equal(missingOwner.status, 400);
    assert.equal(missingOwner.body.error.field, 'owner');
  });

  test('notes and pending or completed actions support audited edit and delete mutations', async () => {
    const agreement = (await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo editable' }, cookie: session })).body.agreement;
    const note = (await app.json('POST', `/api/agreements/${agreement.id}/actions`, { body: { text: 'Nota inicial', kind: 'note' }, cookie: session })).body.action;
    const editedNote = await app.json('PATCH', `/api/actions/${note.id}`, { body: { text: 'Nota corregida' }, cookie: session });
    assert.equal(editedNote.body.action.text, 'Nota corregida');
    assert.equal((await app.json('DELETE', `/api/actions/${note.id}`, { cookie: session })).body.deleted, true);

    const action = (await app.json('POST', `/api/agreements/${agreement.id}/actions`, { body: { text: 'Renovar', dueDate: '2026-12-10' }, cookie: session })).body.action;
    const editedAction = await app.json('PATCH', `/api/actions/${action.id}`, { body: { text: 'Renovar contrato', dueDate: '2026-12-11', status: 'completed' }, cookie: session });
    assert.equal(editedAction.body.action.text, 'Renovar contrato');
    assert.equal(editedAction.body.action.status, 'completed');
    assert.equal(editedAction.body.nextActionDate, '');
    const reopened = await app.json('PATCH', `/api/actions/${action.id}`, { body: { status: 'pending' }, cookie: session });
    assert.equal(reopened.body.nextActionDate, '2026-12-11');
    const deleted = await app.json('DELETE', `/api/actions/${action.id}`, { cookie: session });
    assert.equal(deleted.body.nextActionDate, '');

    const history = await app.json('GET', `/api/agreements/${agreement.id}/events`, { cookie: session });
    assert.ok(history.body.events.some((event) => event.action === 'note_created'));
    assert.ok(history.body.events.some((event) => event.action === 'note_updated'));
    assert.ok(history.body.events.some((event) => event.action === 'note_deleted'));
    assert.ok(history.body.events.some((event) => event.action === 'action_completed'));
    assert.ok(history.body.events.some((event) => event.action === 'action_reopened'));
    assert.ok(history.body.events.some((event) => event.action === 'action_deleted'));
  });

  test('pending dated actions drive the next action date of their record', async () => {
    const created = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa con agenda', category: 'Cross-selling', nextActionDate: '2026-12-31' }, cookie: session });
    const id = created.body.initiative.id;
    const nextActionDate = () => app.db.prepare('SELECT next_action_date FROM initiatives WHERE id = ?').get(id).next_action_date;

    // No pending dated actions means the parent date is cleared.
    const undated = await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Sin fecha' }, cookie: session });
    assert.equal(undated.body.nextActionDate, '');
    assert.equal(nextActionDate(), '');
    const invalid = await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Fecha rota', dueDate: '2026-02-30' }, cookie: session });
    assert.equal(invalid.status, 400);

    const later = await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Más tarde', dueDate: '2026-12-10' }, cookie: session });
    assert.equal(later.body.nextActionDate, '2026-12-10');
    const sooner = await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Antes', dueDate: '2026-11-20' }, cookie: session });
    assert.equal(sooner.body.nextActionDate, '2026-11-20');
    assert.equal(nextActionDate(), '2026-11-20');

    // While dated pending actions exist, a next action date sent with the record is ignored.
    const edited = await app.json('PATCH', `/api/initiatives/${id}`, { body: { nextActionDate: '2027-01-15' }, cookie: session });
    assert.equal(edited.status, 200);
    assert.equal(nextActionDate(), '2026-11-20');

    // An overdue pending action wins: it is the most urgent one.
    const overdue = await app.json('PATCH', `/api/actions/${later.body.action.id}`, { body: { dueDate: '2025-01-05' }, cookie: session });
    assert.equal(overdue.status, 200);
    assert.equal(overdue.body.action.dueDate, '2025-01-05');
    assert.equal(overdue.body.action.status, 'pending');
    assert.equal(overdue.body.nextActionDate, '2025-01-05');

    // Completing it moves the date to the next pending one; reopening brings it back.
    const completed = await app.json('PATCH', `/api/actions/${later.body.action.id}`, { body: { status: 'completed' }, cookie: session });
    assert.equal(completed.body.nextActionDate, '2026-11-20');
    const reopened = await app.json('PATCH', `/api/actions/${later.body.action.id}`, { body: { status: 'pending' }, cookie: session });
    assert.equal(reopened.body.nextActionDate, '2025-01-05');

    const scheduled = await app.json('GET', '/api/actions', { cookie: session });
    assert.equal(scheduled.status, 200);
    const mine = scheduled.body.actions.filter((item) => item.entityId === id);
    assert.deepEqual(mine.map((item) => [item.text, item.dueDate, item.entityType]), [['Más tarde', '2025-01-05', 'initiative'], ['Antes', '2026-11-20', 'initiative']]);
    assert.equal((await app.json('GET', '/api/actions')).status, 401);

    // Without dated pending actions the date clears and remains editable.
    await app.json('PATCH', `/api/actions/${later.body.action.id}`, { body: { status: 'completed' }, cookie: session });
    const undatedAgain = await app.json('PATCH', `/api/actions/${sooner.body.action.id}`, { body: { dueDate: '' }, cookie: session });
    assert.equal(undatedAgain.body.nextActionDate, '');
    const manual = await app.json('PATCH', `/api/initiatives/${id}`, { body: { nextActionDate: '2027-02-01' }, cookie: session });
    assert.equal(manual.status, 200);
    assert.equal(nextActionDate(), '2027-02-01');

    const note = await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Nota', kind: 'note' }, cookie: session });
    assert.equal((await app.json('PATCH', `/api/actions/${note.body.action.id}`, { body: { dueDate: '2026-11-30' }, cookie: session })).status, 400);
    assert.equal((await app.json('PATCH', `/api/actions/${note.body.action.id}`, { body: {}, cookie: session })).status, 400);
  });

  test('opportunity next action date follows its pending dated actions', async () => {
    const created = (await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Oportunidad con agenda' }, cookie: session })).body.opportunity;
    const id = created.id;
    const action = await app.json('POST', `/api/opportunities/${id}/actions`, { body: { text: 'Enviar propuesta', dueDate: '2026-11-28' }, cookie: session });
    assert.equal(action.body.nextActionDate, '2026-11-28');
    const ignored = await app.json('PATCH', `/api/opportunities/${id}`, { body: { nextActionDate: '2027-03-01' }, cookie: session });
    assert.equal(ignored.status, 200);
    assert.equal(ignored.body.opportunity.nextActionDate, '2026-11-28');
  });

  test('opportunity milestones are private to their owner, link safely to actions, and remain in history', async () => {
    const first = (await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Oportunidad con hitos', deliveryType: 'LOB' }, cookie: session })).body.opportunity;
    const second = (await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Otra oportunidad' }, cookie: session })).body.opportunity;
    assert.equal(first.deliveryType, 'LOB');
    const invalidDeliveryType = await app.json('PATCH', `/api/opportunities/${first.id}`, { body: { deliveryType: 'External' }, cookie: session });
    assert.equal(invalidDeliveryType.status, 400);
    const changedDeliveryType = await app.json('PATCH', `/api/opportunities/${first.id}`, { body: { deliveryType: 'Propio' }, cookie: session });
    assert.equal(changedDeliveryType.body.opportunity.deliveryType, 'Propio');
    const milestone = await app.json('POST', `/api/opportunities/${first.id}/milestones`, { body: { title: 'Propuesta', dueDate: '2026-12-01' }, cookie: session });
    assert.equal(milestone.status, 201);
    const otherOwner = await app.json('POST', `/api/opportunities/${second.id}/actions`, { body: { text: 'No compartir', milestoneId: milestone.body.milestone.id }, cookie: session });
    assert.equal(otherOwner.status, 400);

    const action = await app.json('POST', `/api/opportunities/${first.id}/actions`, { body: { text: 'Enviar propuesta', dueDate: '2026-12-01', milestoneId: milestone.body.milestone.id }, cookie: session });
    assert.equal(action.body.action.milestoneId, milestone.body.milestone.id);
    const updated = await app.json('PATCH', `/api/actions/${action.body.action.id}`, { body: { text: 'Enviar versión final', dueDate: '2026-12-02', milestoneId: '' }, cookie: session });
    assert.equal(updated.body.action.text, 'Enviar versión final');
    assert.equal(updated.body.action.milestoneId, '');
    assert.equal(updated.body.nextActionDate, '2026-12-02');
    const changedMilestone = await app.json('PATCH', `/api/milestones/${milestone.body.milestone.id}`, { body: { dueDate: '2026-12-03' }, cookie: session });
    assert.equal(changedMilestone.body.milestone.dueDate, '2026-12-03');
    assert.equal(changedMilestone.body.milestone.completed, false);
    assert.equal(changedMilestone.body.milestone.completedAt, '');
    const completedMilestone = await app.json('PATCH', `/api/milestones/${milestone.body.milestone.id}`, { body: { completed: true }, cookie: session });
    assert.equal(completedMilestone.status, 200);
    assert.equal(completedMilestone.body.milestone.completed, true);
    assert.ok(completedMilestone.body.milestone.completedAt);
    const invalidCompletion = await app.json('PATCH', `/api/milestones/${milestone.body.milestone.id}`, { body: { completed: 'true' }, cookie: session });
    assert.equal(invalidCompletion.status, 400);
    const listedMilestone = await app.json('GET', `/api/opportunities/${first.id}/milestones`, { cookie: session });
    assert.equal(listedMilestone.body.milestones[0].completed, true);
    const reopenedMilestone = await app.json('PATCH', `/api/milestones/${milestone.body.milestone.id}`, { body: { completed: false }, cookie: session });
    assert.equal(reopenedMilestone.body.milestone.completed, false);
    assert.equal(reopenedMilestone.body.milestone.completedAt, '');

    await app.json('PATCH', `/api/actions/${action.body.action.id}`, { body: { milestoneId: milestone.body.milestone.id }, cookie: session });
    const removed = await app.json('DELETE', `/api/milestones/${milestone.body.milestone.id}`, { cookie: session });
    assert.equal(removed.status, 200);
    const actions = await app.json('GET', `/api/opportunities/${first.id}/actions`, { cookie: session });
    assert.equal(actions.body.actions[0].milestoneId, '');
    assert.equal(app.db.prepare('SELECT milestone_id FROM record_actions WHERE id = ?').get(action.body.action.id).milestone_id, null);
    const history = await app.json('GET', `/api/opportunities/${first.id}/events`, { cookie: session });
    assert.ok(history.body.events.some((event) => event.detail.action === 'milestone_created'));
    assert.ok(history.body.events.some((event) => event.detail.action === 'milestone_updated'));
    assert.ok(history.body.events.some((event) => event.detail.action === 'milestone_completed'));
    assert.ok(history.body.events.some((event) => event.detail.action === 'milestone_reopened'));
    assert.ok(history.body.events.some((event) => event.detail.action === 'milestone_deleted'));
    assert.ok(history.body.events.some((event) => event.detail.action === 'action_milestone_linked'));
    assert.ok(history.body.events.some((event) => event.detail.action === 'action_milestone_unlinked'));
  });

  test('initiatives follow the four-stage lifecycle, fixed categories, priority, status, and services', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente ciclo iniciativa' }, cookie: session });
    const services = await app.json('GET', '/api/services', { cookie: session });
    const serviceA = services.body.records.find((item) => item.name === 'QA Automation');
    const serviceB = services.body.records.find((item) => item.name === 'QA Consulting');

    const created = await app.json('POST', '/api/initiatives', {
      body: {
        title: 'Iniciativa comercial',
        category: 'Desarrollo de negocio en cliente existente',
        clientId: client.body.record.id,
        priority: 'Alta',
        nextAction: 'Agendar reunión',
        nextActionDate: '2026-12-15',
        description: 'Ampliar alcance de QA',
        operationalStatus: 'active',
        serviceIds: [serviceA.id, serviceB.id, serviceA.id],
        links: [{ title: 'Enlace Workspace', url: 'https://workspaces.example/initiative' }],
      },
      cookie: session,
    });
    assert.equal(created.status, 201);
    const initiative = created.body.initiative;
    assert.equal(initiative.stage, 'pending');
    assert.equal(initiative.category, 'Desarrollo de negocio en cliente existente');
    assert.equal(initiative.priority, 'Alta');
    assert.equal(initiative.nextAction, 'Agendar reunión');
    assert.equal(initiative.nextActionDate, '2026-12-15');
    assert.equal(initiative.description, 'Ampliar alcance de QA');
    assert.equal(initiative.operationalStatus, 'active');
    assert.deepEqual(initiative.services.map((item) => item.id).sort(), [serviceA.id, serviceB.id].sort());
    assert.equal(initiative.links.length, 1);
    assert.equal(initiative.archivedAt, '');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM initiative_services WHERE initiative_id = ?').get(initiative.id).count, 2);

    for (const stage of ['in_progress', 'following', 'completed', 'pending']) {
      const moved = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { stage }, cookie: session });
      assert.equal(moved.status, 200);
      assert.equal(moved.body.initiative.stage, stage);
    }

    const paused = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { operationalStatus: 'paused' }, cookie: session });
    assert.equal(paused.body.initiative.operationalStatus, 'paused');
    assert.equal(paused.body.initiative.stage, 'pending');
    const discarded = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { operationalStatus: 'discarded' }, cookie: session });
    assert.equal(discarded.body.initiative.operationalStatus, 'discarded');

    for (const category of ['Prospección externa', 'Desarrollo de negocio interno (Seidor/Towers)', 'Desarrollo de nuevos servicios QE', 'Alianzas/colaboraciones', 'Otros']) {
      const response = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { category }, cookie: session });
      assert.equal(response.status, 200);
      assert.equal(response.body.initiative.category, category);
    }
    const badCategory = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { category: 'external' }, cookie: session });
    assert.equal(badCategory.status, 400);
    const badPriority = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { priority: 'Urgente' }, cookie: session });
    assert.equal(badPriority.status, 400);
    const badStatus = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { operationalStatus: 'archived' }, cookie: session });
    assert.equal(badStatus.status, 400);
    const invalidStage = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { stage: 'prospecting' }, cookie: session });
    assert.equal(invalidStage.status, 400);

    const clearedServices = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { serviceIds: [] }, cookie: session });
    assert.deepEqual(clearedServices.body.initiative.services, []);
    const clearedLinks = await app.json('PATCH', `/api/initiatives/${initiative.id}`, { body: { links: [] }, cookie: session });
    assert.deepEqual(clearedLinks.body.initiative.links, []);
  });

  test('initiatives expose generated opportunities without coupling lifecycles', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente oportunidades generadas' }, cookie: session });
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa con derivadas', clientId: client.body.record.id }, cookie: session });
    const opportunity = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Derivada de iniciativa', initiativeId: initiative.body.initiative.id },
      cookie: session,
    });
    assert.equal(opportunity.status, 201);

    const listed = await app.json('GET', '/api/initiatives', { cookie: session });
    const row = listed.body.initiatives.find((item) => item.id === initiative.body.initiative.id);
    assert.equal(row.linkedOpportunityCount, 1);
    assert.equal(row.opportunities[0].id, opportunity.body.opportunity.id);
    assert.equal(row.opportunities[0].archived, false);

    await app.json('PATCH', `/api/opportunities/${opportunity.body.opportunity.id}`, { body: { stage: 'contacted' }, cookie: session });
    const afterMove = await app.json('GET', '/api/initiatives', { cookie: session });
    const movedRow = afterMove.body.initiatives.find((item) => item.id === initiative.body.initiative.id);
    assert.equal(movedRow.stage, 'pending');
    assert.equal(movedRow.opportunities[0].stage, 'contacted');
  });

  test('initiatives archive logically, hide from the active board, and restore without data loss', async () => {
    const created = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa archivada' }, cookie: session });
    const id = created.body.initiative.id;
    await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Revisar alcance' }, cookie: session });

    const archived = await app.json('POST', `/api/initiatives/${id}/archive`, { cookie: session });
    assert.equal(archived.status, 200);
    assert.ok(archived.body.initiative.archivedAt);
    assert.equal(archived.body.initiative.archivedByName, 'Ada Lovelace');
    const blockedEdit = await app.json('PATCH', `/api/initiatives/${id}`, { body: { title: 'No permitido' }, cookie: session });
    assert.equal(blockedEdit.status, 409);
    assert.equal(blockedEdit.body.error.code, 'record_archived');

    const active = await app.json('GET', '/api/initiatives', { cookie: session });
    assert.equal(active.body.initiatives.some((item) => item.id === id), false);
    const archivedList = await app.json('GET', '/api/initiatives?archived=1', { cookie: session });
    assert.equal(archivedList.body.initiatives.some((item) => item.id === id), true);

    const actions = await app.json('GET', `/api/initiatives/${id}/actions`, { cookie: session });
    assert.equal(actions.body.actions.length, 1);

    const restored = await app.json('POST', `/api/initiatives/${id}/restore`, { cookie: session });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.initiative.archivedAt, '');
    const activeAgain = await app.json('GET', '/api/initiatives', { cookie: session });
    assert.equal(activeAgain.body.initiatives.some((item) => item.id === id), true);
  });

  test('retired initiative fields stay readable but cannot be written through the active form', async () => {
    const owner = await app.json('POST', '/api/people', { body: { name: 'Retired Owner' }, cookie: session });
    const tower = await app.json('POST', '/api/towers', { body: { name: 'Retired Tower', responsibleId: owner.body.record.id }, cookie: session });
    const created = await app.json('POST', '/api/initiatives', {
      body: { title: 'Campos retirados', towerId: tower.body.record.id, ownerId: owner.body.record.id, amount: '25000', qaPercent: 20, status: 'won' },
      cookie: session,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.initiative.amount, '0');
    assert.equal(created.body.initiative.qaPercent, 0);
    assert.equal(created.body.initiative.towerId, '');
    assert.equal(created.body.initiative.ownerId, '');
    assert.equal(created.body.initiative.status, 'open');

    app.db.prepare("UPDATE initiatives SET tower_id = ?, amount = '25000', qa_percent = 20, status = 'won' WHERE id = ?").run(tower.body.record.id, created.body.initiative.id);
    const updated = await app.json('PATCH', `/api/initiatives/${created.body.initiative.id}`, {
      body: { amount: '1', qaPercent: 90, status: 'lost', towerId: tower.body.record.id },
      cookie: session,
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.initiative.amount, '25000');
    assert.equal(updated.body.initiative.qaPercent, 20);
    assert.equal(updated.body.initiative.status, 'won');
    assert.equal(updated.body.initiative.towerId, tower.body.record.id);
  });

  test('DELETE opportunity physically removes it with its own rows; archive stays a separate action', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, links: [{ title: 'Carpeta', url: 'https://example.com/a' }] }, cookie: session,
    });
    const id = created.body.opportunity.id;
    const lob = await app.json('POST', '/api/lobs', { body: { name: 'LoB borrado oportunidad' }, cookie: session });
    const services = await app.json('GET', '/api/services', { cookie: session });
    const serviceId = services.body.records.find((item) => item.name === 'API Testing').id;
    await app.json('PATCH', `/api/opportunities/${id}`, { body: { lobIds: [lob.body.record.id], serviceIds: [serviceId] }, cookie: session });
    const action = await app.json('POST', `/api/opportunities/${id}/actions`, { body: { text: 'Preparar propuesta' }, cookie: session });
    const comment = await app.json('POST', `/api/actions/${action.body.action.id}/comments`, { body: { text: 'Revisar versión final' }, cookie: session });
    assert.equal(comment.status, 201);

    const archived = await app.json('POST', `/api/opportunities/${id}/archive`, { cookie: session });
    assert.equal(archived.status, 200);
    assert.ok(archived.body.opportunity.archivedAt);
    assert.equal((await app.json('POST', `/api/opportunities/${id}/restore`, { cookie: session })).status, 200);

    const deleted = await app.json('DELETE', `/api/opportunities/${id}`, { cookie: session });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { deleted: true });
    assert.equal(app.db.prepare('SELECT id FROM opportunities WHERE id = ?').get(id), undefined);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM card_events WHERE card_id = ?').get(id).count, 0);
    assert.ok(app.db.prepare('SELECT COUNT(*) AS count FROM entity_events WHERE entity_type = ? AND entity_id = ?').get('opportunity', id).count > 0);
    const deletedHistory = await app.json('GET', `/api/opportunities/${id}/events`, { cookie: session });
    assert.ok(deletedHistory.body.events.some((event) => event.action === 'deleted'));
    assert.ok(deletedHistory.body.events.some((event) => event.action === 'action_deleted'));
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM record_actions WHERE entity_type = ? AND entity_id = ?').get('opportunity', id).count, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM record_action_comments WHERE action_id = ?').get(action.body.action.id).count, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM workspace_links WHERE entity_type = ? AND entity_id = ?').get('opportunity', id).count, 0);
    for (const table of ['opportunity_towers', 'opportunity_lobs', 'opportunity_services']) {
      assert.equal(app.db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE opportunity_id = ?`).get(id).count, 0, table);
    }
    // The shared master records it pointed to survive.
    assert.ok(app.db.prepare('SELECT id FROM lobs WHERE id = ?').get(lob.body.record.id));
    assert.equal((await app.json('DELETE', `/api/opportunities/${id}`, { cookie: session })).status, 404);

    // Archived opportunities can be deleted too.
    const other = await app.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie: session });
    await app.json('POST', `/api/opportunities/${other.body.opportunity.id}/archive`, { cookie: session });
    assert.equal((await app.json('DELETE', `/api/opportunities/${other.body.opportunity.id}`, { cookie: session })).status, 200);
    assert.equal((await app.json('DELETE', '/api/opportunities/OP-9999', { cookie: session })).status, 404);
    assert.equal((await app.json('DELETE', `/api/opportunities/${id}`)).status, 401);
  });

  test('DELETE initiative removes it with its own rows unless it generated opportunities', async () => {
    const services = await app.json('GET', '/api/services', { cookie: session });
    const serviceId = services.body.records.find((item) => item.name === 'API Testing').id;
    const created = await app.json('POST', '/api/initiatives', {
      body: { title: 'Iniciativa a eliminar', serviceIds: [serviceId], links: [{ title: 'Doc', url: 'https://example.com/i' }] }, cookie: session,
    });
    const id = created.body.initiative.id;
    const action = await app.json('POST', `/api/initiatives/${id}/actions`, { body: { text: 'Revisar alcance' }, cookie: session });
    await app.json('POST', `/api/actions/${action.body.action.id}/comments`, { body: { text: 'Comentario' }, cookie: session });

    const deleted = await app.json('DELETE', `/api/initiatives/${id}`, { cookie: session });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { deleted: true });
    assert.equal(app.db.prepare('SELECT id FROM initiatives WHERE id = ?').get(id), undefined);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM initiative_services WHERE initiative_id = ?').get(id).count, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM record_actions WHERE entity_type = ? AND entity_id = ?').get('initiative', id).count, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM record_action_comments WHERE action_id = ?').get(action.body.action.id).count, 0);
    assert.ok(app.db.prepare('SELECT COUNT(*) AS count FROM entity_events WHERE entity_type = ? AND entity_id = ?').get('initiative', id).count > 0);
    const deletedHistory = await app.json('GET', `/api/initiatives/${id}/events`, { cookie: session });
    assert.ok(deletedHistory.body.events.some((event) => event.action === 'deleted'));
    assert.ok(deletedHistory.body.events.some((event) => event.action === 'action_deleted'));
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM workspace_links WHERE entity_type = ? AND entity_id = ?').get('initiative', id).count, 0);
    assert.equal((await app.json('DELETE', `/api/initiatives/${id}`, { cookie: session })).status, 404);

    // An initiative that generated opportunities (even archived ones) is blocked.
    const source = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa con hijas' }, cookie: session });
    const sourceId = source.body.initiative.id;
    const child = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, initiativeId: sourceId }, cookie: session });
    await app.json('POST', `/api/opportunities/${child.body.opportunity.id}/archive`, { cookie: session });
    const blocked = await app.json('DELETE', `/api/initiatives/${sourceId}`, { cookie: session });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'initiative_in_use');
    assert.equal(blocked.body.error.message, 'No se puede eliminar la iniciativa «Iniciativa con hijas»: ya generó 1 oportunidad.');
    assert.ok(app.db.prepare('SELECT id FROM initiatives WHERE id = ?').get(sourceId));

    // Archive remains a separate action and still works.
    const archived = await app.json('POST', `/api/initiatives/${sourceId}/archive`, { cookie: session });
    assert.equal(archived.status, 200);
    assert.ok(archived.body.initiative.archivedAt);
  });

  test('initiative LoB and Tower relations persist, replace, block master deletes and go away with the initiative', async () => {
    const make = async (kind, body) => (await app.json('POST', `/api/${kind}`, { body, cookie: session })).body.record;
    const person = await make('people', { name: 'Responsable iniciativa LoB' });
    const lobA = await make('lobs', { name: 'LoB iniciativa A' });
    const lobB = await make('lobs', { name: 'LoB iniciativa B' });
    const towerA = await make('towers', { name: 'Tower iniciativa A', responsibleId: person.id });
    const towerB = await make('towers', { name: 'Tower iniciativa B', responsibleId: person.id });

    const created = await app.json('POST', '/api/initiatives', {
      body: { title: 'Iniciativa con LoB y Tower', lobIds: [lobA.id, lobA.id], towerIds: [towerA.id] }, cookie: session,
    });
    assert.equal(created.status, 201);
    const id = created.body.initiative.id;
    assert.deepEqual(created.body.initiative.lobIds, [lobA.id]);
    assert.deepEqual(created.body.initiative.towerIds, [towerA.id]);
    assert.deepEqual(created.body.initiative.lobs.map((item) => item.name), ['LoB iniciativa A']);
    assert.deepEqual(created.body.initiative.towers.map((item) => item.name), ['Tower iniciativa A']);

    const unknown = await app.json('POST', '/api/initiatives', { body: { title: 'LoB inexistente', lobIds: ['missing'] }, cookie: session });
    assert.equal(unknown.status, 400);

    // Omitting a relation keeps it; sending it replaces it in one transaction.
    const untouched = await app.json('PATCH', `/api/initiatives/${id}`, { body: { title: 'Iniciativa renombrada' }, cookie: session });
    assert.deepEqual(untouched.body.initiative.lobIds, [lobA.id]);
    const replaced = await app.json('PATCH', `/api/initiatives/${id}`, { body: { lobIds: [lobB.id], towerIds: [towerA.id, towerB.id] }, cookie: session });
    assert.equal(replaced.status, 200);
    assert.deepEqual(replaced.body.initiative.lobIds, [lobB.id]);
    assert.deepEqual([...replaced.body.initiative.towerIds].sort(), [towerA.id, towerB.id].sort());
    const listed = (await app.json('GET', '/api/initiatives', { cookie: session })).body.initiatives.find((item) => item.id === id);
    assert.deepEqual(listed.lobIds, [lobB.id]);
    const events = await app.json('GET', `/api/initiatives/${id}/events`, { cookie: session });
    assert.ok(events.body.events.some((event) => event.action === 'updated' && event.detail.fields.includes('lobs') && event.detail.fields.includes('towers')));

    // Initiative references block LoB and Tower deletes and LoB deactivation.
    const lobDelete = await app.json('DELETE', `/api/lobs/${lobB.id}`, { cookie: session });
    assert.equal(lobDelete.status, 409);
    assert.equal(lobDelete.body.error.message, 'No se puede eliminar la LoB «LoB iniciativa B»: tiene vínculos con 1 iniciativa.');
    const towerDelete = await app.json('DELETE', `/api/towers/${towerB.id}`, { cookie: session });
    assert.equal(towerDelete.status, 409);
    assert.equal(towerDelete.body.error.message, 'No se puede eliminar la tower «Tower iniciativa B»: tiene vínculos con 1 iniciativa.');
    const lobDeactivate = await app.json('PATCH', `/api/lobs/${lobB.id}`, { body: { active: false }, cookie: session });
    assert.equal(lobDeactivate.status, 409);
    assert.equal((await app.json('DELETE', `/api/lobs/${lobA.id}`, { cookie: session })).status, 200);

    // Deleting the initiative deletes its own join rows and frees the masters.
    const deleted = await app.json('DELETE', `/api/initiatives/${id}`, { cookie: session });
    assert.equal(deleted.status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM initiative_lobs WHERE initiative_id = ?').get(id).count, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM initiative_towers WHERE initiative_id = ?').get(id).count, 0);
    assert.equal((await app.json('DELETE', `/api/lobs/${lobB.id}`, { cookie: session })).status, 200);
    assert.equal((await app.json('DELETE', `/api/towers/${towerB.id}`, { cookie: session })).status, 200);
  });

  test('POST /api/initiatives/:id/convert creates the opportunity and completes the initiative atomically', async () => {
    const client = await app.json('POST', '/api/clients', { body: { name: 'Cliente conversión' }, cookie: session });
    const initiative = await app.json('POST', '/api/initiatives', {
      body: { title: 'Iniciativa a convertir', clientId: client.body.record.id, stage: 'following' }, cookie: session,
    });
    const id = initiative.body.initiative.id;
    const stageOf = (initiativeId) => app.db.prepare('SELECT stage FROM initiatives WHERE id = ?').get(initiativeId).stage;
    const generatedCount = () => app.db.prepare('SELECT COUNT(*) AS count FROM opportunities WHERE initiative_id = ?').get(id).count;

    // Invalid opportunity data (the user never saved a valid form): nothing changes.
    const invalid = await app.json('POST', `/api/initiatives/${id}/convert`, {
      body: { ...OPPORTUNITY_PAYLOAD, opportunityType: '' }, cookie: session,
    });
    assert.equal(invalid.status, 400);
    assert.equal(stageOf(id), 'following');
    assert.equal(generatedCount(), 0);

    // A failure while completing the initiative rolls back the opportunity insert too.
    app.db.exec("CREATE TEMP TRIGGER fail_initiative_complete BEFORE UPDATE OF stage ON initiatives WHEN NEW.stage = 'completed' BEGIN SELECT RAISE(ABORT, 'forced failure'); END");
    const failed = await app.json('POST', `/api/initiatives/${id}/convert`, { body: OPPORTUNITY_PAYLOAD, cookie: session });
    app.db.exec('DROP TRIGGER fail_initiative_complete');
    assert.equal(failed.status, 500);
    assert.equal(stageOf(id), 'following');
    assert.equal(generatedCount(), 0);

    const converted = await app.json('POST', `/api/initiatives/${id}/convert`, {
      body: { ...OPPORTUNITY_PAYLOAD, clientId: client.body.record.id, origin: 'Otros', initiativeId: '' }, cookie: session,
    });
    assert.equal(converted.status, 201);
    assert.equal(converted.body.opportunity.initiativeId, id);
    assert.equal(converted.body.opportunity.origin, 'Iniciativa interna');
    assert.equal(converted.body.opportunity.clientId, client.body.record.id);
    assert.equal(converted.body.initiative.stage, 'completed');
    assert.equal(converted.body.initiative.linkedOpportunityCount, 1);

    const history = await app.json('GET', `/api/initiatives/${id}/events`, { cookie: session });
    const event = history.body.events.find((item) => item.action === 'converted');
    assert.ok(event);
    assert.deepEqual(event.detail, { opportunityId: converted.body.opportunity.id, fields: ['stage'], from: 'following', to: 'completed' });

    // Linking an opportunity through the regular endpoints never completes an initiative.
    const other = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa solo vinculada', stage: 'in_progress' }, cookie: session });
    const otherId = other.body.initiative.id;
    const linked = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, origin: 'Iniciativa interna', initiativeId: otherId }, cookie: session,
    });
    assert.equal(linked.status, 201);
    const plain = await app.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie: session });
    const relinked = await app.json('PATCH', `/api/opportunities/${plain.body.opportunity.id}`, {
      body: { origin: 'Iniciativa interna', initiativeId: otherId }, cookie: session,
    });
    assert.equal(relinked.status, 200);
    assert.equal(stageOf(otherId), 'in_progress');

    // Missing, archived, wrong method and anonymous requests.
    assert.equal((await app.json('POST', '/api/initiatives/IN-9999/convert', { body: OPPORTUNITY_PAYLOAD, cookie: session })).status, 404);
    await app.json('POST', `/api/initiatives/${otherId}/archive`, { cookie: session });
    const archived = await app.json('POST', `/api/initiatives/${otherId}/convert`, { body: OPPORTUNITY_PAYLOAD, cookie: session });
    assert.equal(archived.status, 409);
    assert.equal((await app.json('GET', `/api/initiatives/${id}/convert`, { cookie: session })).status, 405);
    assert.equal((await app.json('POST', `/api/initiatives/${id}/convert`, { body: OPPORTUNITY_PAYLOAD })).status, 401);
  });

  test('DELETE /api/initiatives/:id/opportunities/:id detaches but preserves an archived opportunity', async () => {
    const createdInitiative = await app.json('POST', '/api/initiatives', {
      body: { title: 'Iniciativa para desvincular', stage: 'following' }, cookie: session,
    });
    const initiativeId = createdInitiative.body.initiative.id;
    const converted = await app.json('POST', `/api/initiatives/${initiativeId}/convert`, {
      body: OPPORTUNITY_PAYLOAD, cookie: session,
    });
    assert.equal(converted.status, 201);
    const opportunityId = converted.body.opportunity.id;
    await app.json('POST', `/api/opportunities/${opportunityId}/archive`, { cookie: session });

    const otherInitiative = await app.json('POST', '/api/initiatives', {
      body: { title: 'Otra iniciativa' }, cookie: session,
    });
    const before = app.db.prepare('SELECT * FROM opportunities WHERE id = ?').get(opportunityId);
    const wrongPair = await app.json('DELETE', `/api/initiatives/${otherInitiative.body.initiative.id}/opportunities/${opportunityId}`, { cookie: session });
    assert.equal(wrongPair.status, 404);
    assert.equal(app.db.prepare('SELECT initiative_id FROM opportunities WHERE id = ?').get(opportunityId).initiative_id, initiativeId);

    const missingPair = await app.json('DELETE', `/api/initiatives/${initiativeId}/opportunities/OP-999999`, { cookie: session });
    assert.equal(missingPair.status, 404);
    assert.equal((await app.json('DELETE', `/api/initiatives/IN-999999/opportunities/${opportunityId}`, { cookie: session })).status, 404);

    const detached = await app.json('DELETE', `/api/initiatives/${initiativeId}/opportunities/${opportunityId}`, { cookie: session });
    assert.equal(detached.status, 200);
    assert.equal(detached.body.initiative.id, initiativeId);
    assert.equal(detached.body.initiative.linkedOpportunityCount, 0);
    assert.deepEqual(detached.body.initiative.opportunities, []);
    assert.equal(detached.body.opportunity.id, opportunityId);
    assert.equal(detached.body.opportunity.initiativeId, '');
    assert.equal(detached.body.opportunity.origin, 'Iniciativa interna');
    assert.ok(detached.body.opportunity.archivedAt);
    const after = app.db.prepare('SELECT * FROM opportunities WHERE id = ?').get(opportunityId);
    const expectedAfter = Object.fromEntries(Object.entries(before));
    expectedAfter.initiative_id = null;
    assert.deepEqual(Object.fromEntries(Object.entries(after)), expectedAfter);
    assert.equal(after.initiative_id, null);

    const events = await app.json('GET', `/api/initiatives/${initiativeId}/events`, { cookie: session });
    assert.ok(events.body.events.some((event) => event.action === 'opportunity_unlinked' && event.detail.opportunityId === opportunityId));
    assert.equal((await app.json('DELETE', `/api/initiatives/${initiativeId}/opportunities/${opportunityId}`, { cookie: session })).status, 404);
  });

  test('master records and agreements delete physically only when nothing references them', async () => {
    const del = (kind, id) => app.json('DELETE', `/api/${kind}/${id}`, { cookie: session });
    const make = async (kind, body) => (await app.json('POST', `/api/${kind}`, { body, cookie: session })).body.record;
    const expectBlocked = async (kind, id, code, message) => {
      const response = await del(kind, id);
      assert.equal(response.status, 409, `${kind} should be blocked`);
      assert.equal(response.body.error.code, code);
      assert.equal(response.body.error.message, message);
    };

    // Unreferenced records of every kind delete together with their own history.
    const freePerson = await make('people', { name: 'Persona libre' });
    const freeClient = await make('clients', { name: 'Cliente libre' });
    const freeLob = await make('lobs', { name: 'LoB libre' });
    const freeService = await make('services', { name: 'Servicio libre' });
    const freeTower = await make('towers', { name: 'Tower libre', responsibleId: freePerson.id });
    for (const [kind, record] of [['towers', freeTower], ['clients', freeClient], ['lobs', freeLob], ['services', freeService], ['people', freePerson]]) {
      const response = await del(kind, record.id);
      assert.equal(response.status, 200, kind);
      assert.deepEqual(response.body, { deleted: true });
      assert.equal(app.db.prepare(`SELECT id FROM ${kind} WHERE id = ?`).get(record.id), undefined, kind);
      assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM entity_events WHERE entity_type = ? AND entity_id = ?').get(kind, record.id).count, 0, kind);
    }
    assert.equal((await del('clients', 'missing')).status, 404);
    assert.equal((await app.json('DELETE', `/api/clients/${freeClient.id}`)).status, 401);

    const owner = await make('people', { name: 'Persona bloqueante' });
    const lob = await make('lobs', { name: 'LoB bloqueada' });
    const towerA = await make('towers', { name: 'Tower A bloqueo', responsibleId: owner.id, lobId: lob.id });
    await make('towers', { name: 'Tower B bloqueo', responsibleId: owner.id, lobId: lob.id });
    const client = await make('clients', { name: 'Cliente bloqueado' });
    const service = await make('services', { name: 'Servicio bloqueado' });
    const opportunity = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, clientId: client.id, ownerId: owner.id, towerIds: [towerA.id], lobIds: [lob.id], serviceIds: [service.id] },
      cookie: session,
    });
    assert.equal(opportunity.status, 201);
    // Archived records still block.
    await app.json('POST', `/api/opportunities/${opportunity.body.opportunity.id}/archive`, { cookie: session });
    await expectBlocked('lobs', lob.id, 'lob_in_use', 'No se puede eliminar la LoB «LoB bloqueada»: tiene vínculos con 2 towers y 1 oportunidad.');
    await expectBlocked('towers', towerA.id, 'tower_in_use', 'No se puede eliminar la tower «Tower A bloqueo»: tiene vínculos con 1 oportunidad.');

    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa bloqueante', clientId: client.id, serviceIds: [service.id] }, cookie: session });
    const agreement = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo bloqueante', clientId: client.id, ownerId: owner.id }, cookie: session });
    assert.equal(agreement.status, 201);
    await expectBlocked('clients', client.id, 'client_in_use', 'No se puede eliminar el cliente «Cliente bloqueado»: tiene vínculos con 1 oportunidad, 1 iniciativa y 1 acuerdo marco.');
    await expectBlocked('services', service.id, 'service_in_use', 'No se puede eliminar el servicio «Servicio bloqueado»: tiene vínculos con 1 oportunidad y 1 iniciativa.');
    await expectBlocked('people', owner.id, 'person_in_use', 'No se puede eliminar el responsable «Persona bloqueante»: tiene vínculos con 2 towers, 1 oportunidad y 1 acuerdo marco.');

    // Legacy columns count too: initiatives.tower_id and initiative owners.
    app.db.prepare('UPDATE initiatives SET tower_id = ?, owner_id = ? WHERE id = ?').run(towerA.id, owner.id, initiative.body.initiative.id);
    await expectBlocked('towers', towerA.id, 'tower_in_use', 'No se puede eliminar la tower «Tower A bloqueo»: tiene vínculos con 1 oportunidad y 1 iniciativa.');
    await expectBlocked('people', owner.id, 'person_in_use', 'No se puede eliminar el responsable «Persona bloqueante»: tiene vínculos con 2 towers, 1 oportunidad, 1 iniciativa y 1 acuerdo marco.');

    // Blocked records are untouched, and deactivation is still a separate PATCH.
    assert.ok(app.db.prepare('SELECT id FROM clients WHERE id = ?').get(client.id));
    const deactivated = await app.json('PATCH', `/api/clients/${client.id}`, { body: { active: false }, cookie: session });
    assert.equal(deactivated.status, 200);
    assert.equal(deactivated.body.record.active, false);

    // Agreements: nothing references them, so they delete with their history.
    const agreementId = agreement.body.agreement.id;
    const removed = await app.json('DELETE', `/api/agreements/${agreementId}`, { cookie: session });
    assert.equal(removed.status, 200);
    assert.equal(app.db.prepare('SELECT id FROM framework_agreements WHERE id = ?').get(agreementId), undefined);
    assert.ok(app.db.prepare('SELECT COUNT(*) AS count FROM entity_events WHERE entity_type = ? AND entity_id = ?').get('agreement', agreementId).count > 0);
    const deletedHistory = await app.json('GET', `/api/agreements/${agreementId}/events`, { cookie: session });
    assert.ok(deletedHistory.body.events.some((event) => event.action === 'deleted'));
    assert.equal((await app.json('DELETE', `/api/agreements/${agreementId}`, { cookie: session })).status, 404);
    assert.equal((await app.json('DELETE', `/api/agreements/${agreementId}`)).status, 401);

    // Once its references are gone, the client and service can be deleted.
    await app.json('DELETE', `/api/opportunities/${opportunity.body.opportunity.id}`, { cookie: session });
    await app.json('DELETE', `/api/initiatives/${initiative.body.initiative.id}`, { cookie: session });
    assert.equal((await del('clients', client.id)).status, 200);
    assert.equal((await del('services', service.id)).status, 200);
  });

  test('amount and QA percentage reject invalid values', async () => {
    const negativeAmount = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, amount: '-1' }, cookie: session });
    const badPercent = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, qaPercent: 101 }, cookie: session });
    assert.equal(negativeAmount.status, 400);
    assert.equal(badPercent.status, 400);
  });

  test('created ids stay unique and fully padded to six digits', async () => {
    const first = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Idempotencia A' },
      cookie: session,
    });
    const second = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Idempotencia B' },
      cookie: session,
    });

    assert.notEqual(first.body.opportunity.id, second.body.opportunity.id);
    assert.match(first.body.opportunity.id, /^OP-\d{6}$/);
    assert.match(second.body.opportunity.id, /^OP-\d{6}$/);
  });

  test('opportunity and initiative IDs start at their prefixes and advance without changing legacy records', async () => {
    const fresh = await startTestServer();
    try {
      const registered = await fresh.register({ email: 'sequence@example.com', name: 'Sequence User', password: 'password123' });
      const cookie = registered.cookie;
      const opportunity = await fresh.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie });
      fresh.db.exec(`CREATE TRIGGER reject_initiative_event BEFORE INSERT ON entity_events
        WHEN NEW.entity_type = 'initiative' BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
      const rolledBack = await fresh.json('POST', '/api/initiatives', { body: { title: 'No debe persistir' }, cookie });
      assert.equal(rolledBack.status, 500);
      assert.equal(fresh.db.prepare('SELECT COUNT(*) AS count FROM initiatives').get().count, 0);
      fresh.db.exec('DROP TRIGGER reject_initiative_event');
      const initiative = await fresh.json('POST', '/api/initiatives', { body: { title: 'Primera iniciativa', amount: '100' }, cookie });
      assert.equal(opportunity.body.opportunity.id, 'OP-000001');
      assert.equal(initiative.body.initiative.id, 'IN-000001');

      const now = new Date().toISOString();
      fresh.db.prepare(`INSERT INTO opportunities (id,title,account,amount,stage,tower,owner,due,tags,created_at,updated_at) VALUES ('OP-000012','Legacy OP','','0','prospecting','','','','[]',?,?)`).run(now, now);
      fresh.db.prepare(`INSERT INTO opportunities (id,title,account,amount,stage,tower,owner,due,tags,created_at,updated_at) VALUES ('O-0009','Legacy O','','0','prospecting','','','','[]',?,?)`).run(now, now);
      fresh.db.prepare(`INSERT INTO card_events (card_id,user_name,action,detail,created_at) VALUES ('OP-000012','Sistema','created','{}',?)`).run(now);
      fresh.db.prepare(`INSERT INTO initiatives (id,title,created_at,updated_at) VALUES ('IN-000007','Legacy IN',?,?)`).run(now, now);
      fresh.db.prepare(`INSERT INTO initiatives (id,title,created_at,updated_at) VALUES ('legacy-initiative','Legacy initiative',?,?)`).run(now, now);

      const nextOpportunity = await fresh.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Siguiente oportunidad' }, cookie });
      const nextInitiative = await fresh.json('POST', '/api/initiatives', { body: { title: 'Siguiente iniciativa' }, cookie });
      assert.equal(nextOpportunity.body.opportunity.id, 'OP-000013');
      assert.equal(nextInitiative.body.initiative.id, 'IN-000008');
      assert.ok(fresh.db.prepare('SELECT id FROM opportunities WHERE id = ?').get('O-0009'));
      assert.ok(fresh.db.prepare('SELECT id FROM opportunities WHERE id = ?').get('OP-000012'));
      assert.ok(fresh.db.prepare('SELECT id FROM card_events WHERE card_id = ?').get('OP-000012'));
      assert.ok(fresh.db.prepare('SELECT id FROM initiatives WHERE id = ?').get('legacy-initiative'));
    } finally {
      await fresh.cleanup();
    }
  });

  test('framework agreement IDs use the AM prefix with six digits and continue after the highest stored one', async () => {
    const fresh = await startTestServer();
    try {
      const { cookie } = await fresh.register({ email: 'agreements-seq@example.com', name: 'Agreement User', password: 'password123' });
      const first = await fresh.json('POST', '/api/agreements', { body: { title: 'Primer acuerdo' }, cookie });
      assert.equal(first.status, 201);
      assert.equal(first.body.agreement.id, 'AM-000001');
      assert.equal(fresh.db.prepare("SELECT COUNT(*) AS count FROM entity_events WHERE entity_type = 'agreement' AND entity_id = 'AM-000001'").get().count, 1);

      fresh.db.prepare("INSERT INTO framework_agreements (id, title, created_at, updated_at) VALUES ('AM-012345', 'Importado', 'x', 'x')").run();
      const next = await fresh.json('POST', '/api/agreements', { body: { title: 'Siguiente acuerdo' }, cookie });
      assert.equal(next.body.agreement.id, 'AM-012346');

      // The old four-digit generator wrapped at 10000; six digits keep counting.
      fresh.db.prepare("INSERT INTO opportunities (id,title,account,amount,stage,tower,owner,due,tags,created_at,updated_at) VALUES ('OP-009999','Borde','','0','prospecting','','','','[]','x','x')").run();
      const opportunity = await fresh.json('POST', '/api/opportunities', { body: OPPORTUNITY_PAYLOAD, cookie });
      assert.equal(opportunity.body.opportunity.id, 'OP-010000');

      fresh.db.prepare("INSERT INTO initiatives (id, title, created_at, updated_at) VALUES ('IN-999999', 'Último', 'x', 'x')").run();
      const exhausted = await fresh.json('POST', '/api/initiatives', { body: { title: 'Sin hueco' }, cookie });
      assert.equal(exhausted.status, 500);
      assert.equal(exhausted.body.error.code, 'id_generation_failed');
    } finally {
      await fresh.cleanup();
    }
  });

  test('PATCH with identical values writes no event', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Sin cambios' },
      cookie: session,
    });
    const { id } = created.body.opportunity;

    const before = await app.json('GET', `/api/opportunities/${id}/events`, { cookie: session });
    const patch = await app.json('PATCH', `/api/opportunities/${id}`, {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Sin cambios' },
      cookie: session,
    });
    const after = await app.json('GET', `/api/opportunities/${id}/events`, { cookie: session });

    assert.equal(patch.status, 200);
    assert.deepEqual(patch.body.events, []);
    assert.equal(patch.body.opportunity.title, 'Sin cambios');
    assert.equal(after.body.events.length, before.body.events.length);
  });

  test('a stage change writes exactly one moved event', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Cambio de etapa' },
      cookie: session,
    });
    const { id } = created.body.opportunity;

    const patch = await app.json('PATCH', `/api/opportunities/${id}`, {
      body: { stage: 'proposal' },
      cookie: session,
    });

    assert.equal(patch.status, 200);
    assert.equal(patch.body.opportunity.stage, 'proposal');
    assert.equal(patch.body.events.length, 1);
    assert.equal(patch.body.events[0].action, 'moved');
    assert.deepEqual(patch.body.events[0].detail, { from: 'prospecting', to: 'proposal' });
    assert.equal(patch.body.events[0].userName, 'Ada Lovelace');

    const events = await app.json('GET', `/api/opportunities/${id}/events`, { cookie: session });
    assert.equal(events.body.events.filter((event) => event.action === 'moved').length, 1);
  });

  test('a field change writes an updated event with field names only', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Título original' },
      cookie: session,
    });
    const { id } = created.body.opportunity;

    const patch = await app.json('PATCH', `/api/opportunities/${id}`, {
      body: { title: 'Título renovado', amount: '200.000 €' },
      cookie: session,
    });

    assert.equal(patch.status, 200);
    assert.equal(patch.body.events.length, 1);
    assert.equal(patch.body.events[0].action, 'updated');
    assert.deepEqual(patch.body.events[0].detail.fields, ['title', 'amount']);
    assert.deepEqual(patch.body.events[0].detail.oldValues, { title: 'Título original', amount: '185000' });
    assert.deepEqual(patch.body.events[0].detail.newValues, { title: 'Título renovado', amount: '200000' });
  });

  test('a stage and field change in the same PATCH writes moved then updated', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Doble cambio' },
      cookie: session,
    });
    const { id } = created.body.opportunity;

    const patch = await app.json('PATCH', `/api/opportunities/${id}`, {
      body: { stage: 'contacted', title: 'Doble cambio aplicado' },
      cookie: session,
    });

    assert.equal(patch.status, 200);
    assert.equal(patch.body.events.length, 2);
    assert.equal(patch.body.events[0].action, 'moved');
    assert.deepEqual(patch.body.events[0].detail, { from: 'prospecting', to: 'contacted' });
    assert.equal(patch.body.events[1].action, 'updated');
    assert.deepEqual(patch.body.events[1].detail.fields, ['title']);
    assert.deepEqual(patch.body.events[1].detail.oldValues, { title: 'Doble cambio' });
    assert.deepEqual(patch.body.events[1].detail.newValues, { title: 'Doble cambio aplicado' });

    const stored = await app.json('GET', `/api/opportunities/${id}/events`, { cookie: session });
    // Newest first: the updated event has the higher id.
    assert.deepEqual(
      stored.body.events.map((event) => event.action),
      ['updated', 'moved', 'created'],
    );
  });

  test('PATCH on an unknown opportunity returns 404', async () => {
    const response = await app.json('PATCH', '/api/opportunities/O-0000', {
      body: { title: 'Fantasma' },
      cookie: session,
    });

    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'not_found');
  });

  test('the events endpoint clamps the limit and validates it', async () => {
    const created = await app.json('POST', '/api/opportunities', {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Historial largo' },
      cookie: session,
    });
    const { id } = created.body.opportunity;

    for (let index = 0; index < 5; index += 1) {
      await app.json('PATCH', `/api/opportunities/${id}`, {
        body: { title: `Historial largo ${index}` },
        cookie: session,
      });
    }

    const two = await app.json('GET', `/api/opportunities/${id}/events?limit=2`, { cookie: session });
    assert.equal(two.body.events.length, 2);

    const clampedLow = await app.json('GET', `/api/opportunities/${id}/events?limit=0`, {
      cookie: session,
    });
    assert.equal(clampedLow.body.events.length, 1);

    const clampedHigh = await app.json('GET', `/api/opportunities/${id}/events?limit=10000`, {
      cookie: session,
    });
    assert.equal(clampedHigh.body.events.length, 6);

    const invalid = await app.json('GET', `/api/opportunities/${id}/events?limit=abc`, {
      cookie: session,
    });
    assert.equal(invalid.status, 400);
  });

  test('events for an unknown opportunity return 404', async () => {
    const response = await app.json('GET', '/api/opportunities/O-0000/events', { cookie: session });

    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'not_found');
  });

  test('the opportunity list is ordered by created_at DESC, id DESC', async () => {
    const response = await app.json('GET', '/api/opportunities', { cookie: session });

    assert.equal(response.status, 200);
    const rows = response.body.opportunities;
    assert.ok(rows.length > 0);
    assert.ok(Array.isArray(rows[0].tags));

    const ids = rows.map((row) => row.id);
    assert.equal(new Set(ids).size, ids.length, 'every row must be unique');

    for (let index = 1; index < rows.length; index += 1) {
      const previous = `${rows[index - 1].createdAt}|${rows[index - 1].id}`;
      const current = `${rows[index].createdAt}|${rows[index].id}`;
      assert.ok(previous >= current, `row ${index} breaks the newest-first order`);
    }
  });

  test('logout deletes the session and clears the cookie', async () => {
    const login = await app.login({ email: 'ada@example.com', password: 'password123' });
    assert.equal(login.status, 200);

    const logout = await app.json('POST', '/api/auth/logout', { cookie: login.cookie });
    assert.equal(logout.status, 204);
    assert.match(logout.setCookie, /^crm_session=;/);
    assert.match(logout.setCookie, /Max-Age=0/);

    const afterLogout = await app.json('GET', '/api/me', { cookie: login.cookie });
    assert.equal(afterLogout.status, 401);
  });

  test('five failed logins block the account+ip pair with 429', async () => {
    await app.json('POST', '/api/auth/register', {
      body: {
        email: 'throttled@example.com',
        name: 'Throttled User',
        password: 'password123',
        inviteCode: app.config.inviteCode,
      },
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failure = await app.login({ email: 'throttled@example.com', password: 'nope-nope' });
      assert.equal(failure.status, 401);
    }

    const blocked = await app.login({ email: 'throttled@example.com', password: 'password123' });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'too_many_attempts');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
  });

  test('no response ever exposes password hashes or session tokens', async () => {
    const me = await app.json('GET', '/api/me', { cookie: session });
    const list = await app.json('GET', '/api/opportunities', { cookie: session });

    for (const payload of [me.body, list.body]) {
      const serialized = JSON.stringify(payload);
      assert.ok(!serialized.includes('password'));
      assert.ok(!serialized.includes('scrypt$'));
      assert.ok(!serialized.includes('token_hash'));
    }
  });

  test('the SPA shell is served with no-store and assets are immutable', async () => {
    const index = await fetch(`${app.baseUrl}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    assert.equal(index.headers.get('cache-control'), 'no-store');

    const asset = await fetch(`${app.baseUrl}/assets/app.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type'), /text\/javascript/);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');

    const spaRoute = await fetch(`${app.baseUrl}/pipeline`);
    assert.equal(spaRoute.status, 200);
    assert.match(await spaRoute.text(), /CRM/);

    const missingAsset = await fetch(`${app.baseUrl}/assets/missing.js`);
    assert.equal(missingAsset.status, 404);
  });

  test('static path traversal is rejected', async () => {
    const attempts = [
      '/..%2f..%2fsecret.txt',
      '/assets/..%2f..%2f..%2fsecret.txt',
      '/%2e%2e%2f%2e%2e%2fsecret.txt',
    ];

    for (const attempt of attempts) {
      const response = await rawGet(app.port, attempt);
      assert.equal(statusOf(response), 403, `expected 403 for ${attempt}`);
      assert.ok(!response.includes('top-secret'), `leaked the file for ${attempt}`);
    }
  });

  test('API routes are not reachable through the SPA fallback', async () => {
    const response = await app.json('GET', '/api/does-not-exist');
    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'not_found');
  });

  test('unsupported methods on a known route return 405 with an Allow header', async () => {
    const response = await app.json('DELETE', '/api/opportunities', { cookie: session });

    assert.equal(response.status, 405);
    assert.equal(response.body.error.code, 'method_not_allowed');
    assert.equal(response.headers.get('allow'), 'GET, POST');
  });
});

describe('registration throttle', () => {
  test('guessing the invite code is rate limited per client IP', async () => {
    const app = await startTestServer({ inviteCode: 'correct-code' });
    try {
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        const response = await app.register({
          email: `guess${attempt}@example.com`,
          inviteCode: `wrong-${attempt}`,
        });
        assert.equal(response.status, 403, `attempt ${attempt} should be rejected`);
        assert.equal(response.body.error.code, 'invalid_invite_code');
      }

      const blocked = await app.register({ email: 'guess11@example.com', inviteCode: 'wrong-11' });
      assert.equal(blocked.status, 429);
      assert.equal(blocked.body.error.code, 'too_many_attempts');
      assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    } finally {
      await app.cleanup();
    }
  });

  test('a successful registration clears the failure counter', async () => {
    const app = await startTestServer({ inviteCode: 'correct-code' });
    try {
      // Nine failures leave the bucket one attempt short of the block threshold.
      for (let attempt = 1; attempt <= 9; attempt += 1) {
        const rejected = await app.register({
          email: `typo${attempt}@example.com`,
          inviteCode: 'wrong',
        });
        assert.equal(rejected.status, 403);
      }

      const response = await app.register({ email: 'member@example.com', inviteCode: 'correct-code' });
      assert.equal(response.status, 201);
      assert.equal(response.body.user.role, 'admin');

      // Without the reset the very next failure would trip the limit.
      for (let attempt = 1; attempt <= 9; attempt += 1) {
        const rejected = await app.register({
          email: `again${attempt}@example.com`,
          inviteCode: 'wrong',
        });
        assert.equal(rejected.status, 403, `failure ${attempt} after the reset should not be throttled`);
      }
    } finally {
      await app.cleanup();
    }
  });
});

describe('service fiscal years', () => {
  /** @type {Awaited<ReturnType<typeof startTestServer>>} */
  let app;
  const clock = pinnedYearClock(2026);
  let session;

  /** Sessions expire against the server clock, so each move in time logs in again. */
  async function travelTo(year) {
    clock.year = year;
    const login = await app.login({ email: 'years@example.com', password: 'password123' });
    assert.equal(login.status, 200);
    session = login.cookie;
  }

  async function servicesOf(year) {
    const response = await app.json('GET', `/api/services?year=${year}`, { cookie: session });
    assert.equal(response.status, 200);
    return response.body.records;
  }

  before(async () => {
    app = await startTestServer({ now: clock.now });
    const registered = await app.register({ email: 'years@example.com', name: 'Year Keeper' });
    assert.equal(registered.status, 201);
    session = registered.cookie;
  });

  after(async () => {
    await app.cleanup();
  });

  test('years are listed, created once, validated, and deleted only while empty', async () => {
    const listed = await app.json('GET', '/api/service-years', { cookie: session });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.currentYear, 2026);
    assert.deepEqual(listed.body.years.map(({ year, serviceCount, activeServiceCount }) => [year, serviceCount, activeServiceCount]), [[2026, 9, 9]]);

    const created = await app.json('POST', '/api/service-years', { body: { year: 2030 }, cookie: session });
    assert.equal(created.status, 201);
    assert.equal(created.body.year.year, 2030);
    assert.equal(created.body.year.serviceCount, 0);
    assert.equal(created.body.created, 0);

    const duplicate = await app.json('POST', '/api/service-years', { body: { year: '2030' }, cookie: session });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.message, 'El ejercicio 2030 ya existe.');
    for (const year of [1999, 2101, 2026.5, 'abc', null]) {
      const invalid = await app.json('POST', '/api/service-years', { body: { year }, cookie: session });
      assert.equal(invalid.status, 400, `year ${year} should be rejected`);
    }
    assert.equal((await app.json('POST', '/api/service-years', { body: { year: 2031 } })).status, 401);

    const blocked = await app.json('DELETE', '/api/service-years/2026', { cookie: session });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'service_year_in_use');
    assert.equal(blocked.body.error.message, 'No se puede eliminar el ejercicio 2026: tiene 9 servicios. Elimínalos antes.');
    const service = await app.json('POST', '/api/services', { body: { name: 'Servicio 2030', year: 2030 }, cookie: session });
    assert.equal(service.status, 201);
    assert.equal(service.body.record.year, 2030);
    const blockedOne = await app.json('DELETE', '/api/service-years/2030', { cookie: session });
    assert.equal(blockedOne.body.error.message, 'No se puede eliminar el ejercicio 2030: tiene 1 servicio. Elimínalos antes.');
    assert.equal((await app.json('DELETE', `/api/services/${service.body.record.id}`, { cookie: session })).status, 200);
    const removed = await app.json('DELETE', '/api/service-years/2030', { cookie: session });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { deleted: true });
    assert.equal((await app.json('DELETE', '/api/service-years/2030', { cookie: session })).status, 404);
    assert.equal((await app.json('DELETE', '/api/service-years/2026')).status, 401);
  });

  test('services carry their year, filter by year, and keep names unique per year only', async () => {
    const all = await app.json('GET', '/api/services', { cookie: session });
    assert.ok(all.body.records.every((record) => record.year === 2026));
    assert.equal((await app.json('GET', '/api/services?year=abc', { cookie: session })).status, 400);

    await app.json('POST', '/api/service-years', { body: { year: 2027 }, cookie: session });
    const sameName = await app.json('POST', '/api/services', { body: { name: 'qa automation', year: 2027 }, cookie: session });
    assert.equal(sameName.status, 201);
    const duplicate = await app.json('POST', '/api/services', { body: { name: 'QA AUTOMATION', year: 2027 }, cookie: session });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.message, 'Ya existe un servicio con ese nombre en el ejercicio 2027.');
    // Without a year the service goes to the current one.
    const defaulted = await app.json('POST', '/api/services', { body: { name: 'Servicio sin año' }, cookie: session });
    assert.equal(defaulted.body.record.year, 2026);
    const missingYear = await app.json('POST', '/api/services', { body: { name: 'Servicio futuro', year: 2040 }, cookie: session });
    assert.equal(missingYear.status, 400);
    assert.equal(missingYear.body.error.message, 'El ejercicio 2040 no existe. Créalo en Datos maestros > Servicios.');

    // Moving a service to a year that already has its name is rejected.
    const moveBlocked = await app.json('PATCH', `/api/services/${sameName.body.record.id}`, { body: { year: 2026 }, cookie: session });
    assert.equal(moveBlocked.status, 409);
    const moved = await app.json('PATCH', `/api/services/${defaulted.body.record.id}`, { body: { year: 2027 }, cookie: session });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.record.year, 2027);

    assert.deepEqual((await servicesOf(2027)).map((record) => record.name).sort(), ['Servicio sin año', 'qa automation']);
    assert.equal((await servicesOf(2026)).length, 9);
    for (const id of [sameName.body.record.id, defaulted.body.record.id]) {
      await app.json('DELETE', `/api/services/${id}`, { cookie: session });
    }
  });

  test('copying a year duplicates only active services and skips names already present', async () => {
    const services2026 = await servicesOf(2026);
    const otros = services2026.find((record) => record.name === 'Otros');
    await app.json('PATCH', `/api/services/${otros.id}`, { body: { active: false }, cookie: session });
    await app.json('POST', '/api/services', { body: { name: 'api testing', description: 'Ya existente', year: 2027 }, cookie: session });

    const copied = await app.json('POST', '/api/service-years/2027/copy-from/2026', { cookie: session });
    assert.equal(copied.status, 200);
    assert.equal(copied.body.created, 7);
    assert.equal(copied.body.skipped, 1);
    assert.equal(copied.body.year.serviceCount, 8);
    const services2027 = await servicesOf(2027);
    assert.ok(services2027.every((record) => record.active && record.year === 2027));
    assert.ok(!services2027.some((record) => record.name === 'Otros'));
    assert.equal(services2027.filter((record) => record.name.toLowerCase() === 'api testing').length, 1);
    const sourceIds = new Set(services2026.map((record) => record.id));
    assert.ok(services2027.every((record) => !sourceIds.has(record.id)));
    // The source year is untouched.
    assert.equal((await servicesOf(2026)).length, 9);

    const again = await app.json('POST', '/api/service-years/2027/copy-from/2026', { cookie: session });
    assert.equal(again.body.created, 0);
    assert.equal((await app.json('POST', '/api/service-years/2027/copy-from/2027', { cookie: session })).status, 400);
    assert.equal((await app.json('POST', '/api/service-years/2027/copy-from/2019', { cookie: session })).status, 404);
    assert.equal((await app.json('POST', '/api/service-years/2035/copy-from/2026', { cookie: session })).status, 404);

    // Creating a year can copy in the same transaction; a failed copy leaves no year behind.
    const withCopy = await app.json('POST', '/api/service-years', { body: { year: 2028, copyFromYear: 2026 }, cookie: session });
    assert.equal(withCopy.status, 201);
    assert.equal(withCopy.body.created, 8);
    assert.equal(withCopy.body.year.serviceCount, 8);
    const failedCopy = await app.json('POST', '/api/service-years', { body: { year: 2029, copyFromYear: 2019 }, cookie: session });
    assert.equal(failedCopy.status, 404);
    const years = await app.json('GET', '/api/service-years', { cookie: session });
    assert.deepEqual(years.body.years.map((item) => item.year), [2026, 2027, 2028]);

    await app.json('PATCH', `/api/services/${otros.id}`, { body: { active: true }, cookie: session });
  });

  test('only active services of the current year can be newly assigned; existing links are kept', async () => {
    const byName = (records, name) => records.find((record) => record.name.toLowerCase() === name.toLowerCase());
    const services2026 = await servicesOf(2026);
    const services2027 = await servicesOf(2027);
    const qa2026 = byName(services2026, 'QA Automation');
    const api2026 = byName(services2026, 'API Testing');
    const qa2027 = byName(services2027, 'QA Automation');

    const futureService = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, serviceIds: [qa2027.id] }, cookie: session });
    assert.equal(futureService.status, 400);
    assert.equal(futureService.body.error.message, 'El servicio «QA Automation» pertenece al ejercicio 2027: solo se pueden asignar servicios activos del ejercicio 2026.');
    const opportunity = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, serviceIds: [qa2026.id] }, cookie: session });
    assert.equal(opportunity.status, 201);
    assert.deepEqual(opportunity.body.opportunity.services.map((item) => item.year), [2026]);
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa con ejercicio', serviceIds: [qa2026.id] }, cookie: session });
    assert.equal(initiative.status, 201);
    const opportunityId = opportunity.body.opportunity.id;
    const initiativeId = initiative.body.initiative.id;

    await travelTo(2027);
    const kept = await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { serviceIds: [qa2026.id, qa2027.id] }, cookie: session });
    assert.equal(kept.status, 200);
    assert.deepEqual(kept.body.opportunity.services.map((item) => item.year).sort(), [2026, 2027]);
    const oldYear = await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { serviceIds: [qa2026.id, api2026.id] }, cookie: session });
    assert.equal(oldYear.status, 400);
    assert.match(oldYear.body.error.message, /ejercicio 2026: solo se pueden asignar servicios activos del ejercicio 2027\.$/);
    const initiativeKept = await app.json('PATCH', `/api/initiatives/${initiativeId}`, { body: { serviceIds: [qa2026.id, qa2027.id] }, cookie: session });
    assert.equal(initiativeKept.status, 200);
    assert.equal(initiativeKept.body.initiative.services.length, 2);
    const initiativeOld = await app.json('PATCH', `/api/initiatives/${initiativeId}`, { body: { serviceIds: [api2026.id] }, cookie: session });
    assert.equal(initiativeOld.status, 400);
    const newInitiative = await app.json('POST', '/api/initiatives', { body: { title: 'Nueva', serviceIds: [qa2026.id] }, cookie: session });
    assert.equal(newInitiative.status, 400);

    // Deactivated later, a linked current-year service is still kept but not newly assignable.
    await app.json('PATCH', `/api/services/${qa2027.id}`, { body: { active: false }, cookie: session });
    const keptInactive = await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { serviceIds: [qa2026.id, qa2027.id] }, cookie: session });
    assert.equal(keptInactive.status, 200);
    const inactive = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, serviceIds: [qa2027.id] }, cookie: session });
    assert.equal(inactive.status, 400);
    await app.json('PATCH', `/api/services/${qa2027.id}`, { body: { active: true }, cookie: session });

    // A year without services hints where to create or copy them.
    await travelTo(2029);
    const noServices = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, serviceIds: [qa2027.id] }, cookie: session });
    assert.equal(noServices.status, 400);
    assert.equal(
      noServices.body.error.message,
      'El servicio «QA Automation» pertenece al ejercicio 2027: solo se pueden asignar servicios activos del ejercicio 2029. Crea o copia los servicios del ejercicio 2029 en Datos maestros > Servicios.',
    );
    const unchanged = await app.json('PATCH', `/api/opportunities/${opportunityId}`, { body: { serviceIds: [qa2026.id] }, cookie: session });
    assert.equal(unchanged.status, 200);
    assert.deepEqual(unchanged.body.opportunity.services.map((item) => item.id), [qa2026.id]);
    await travelTo(2026);
  });
});

describe('assignees and notifications', () => {
  /** @type {Awaited<ReturnType<typeof startTestServer>>} */
  let app;
  let ada;
  let bob;
  let eve;

  before(async () => {
    app = await startTestServer();
    ada = await app.register({ email: 'assign-ada@example.com', name: 'Ada Lovelace' });
    bob = await app.register({ email: 'assign-bob@example.com', name: 'Bob Builder' });
    eve = await app.register({ email: 'assign-eve@example.com', name: 'Eve Tester' });
  });

  after(async () => {
    await app.cleanup();
  });

  const notificationsOf = async (user) => (await app.json('GET', '/api/notifications', { cookie: user.cookie })).body;

  test('GET /api/users requires a session and exposes only id and name', async () => {
    const anonymous = await app.json('GET', '/api/users');
    assert.equal(anonymous.status, 401);
    const response = await app.json('GET', '/api/users', { cookie: bob.cookie });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.users.map((user) => user.name), ['Ada Lovelace', 'Bob Builder', 'Eve Tester']);
    for (const user of response.body.users) assert.deepEqual(Object.keys(user).sort(), ['id', 'name']);
    assert.doesNotMatch(JSON.stringify(response.body), /example\.com|password|hash|admin|member/);
  });

  test('assignee must be an existing user; empty values unassign', async () => {
    const invalid = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, assignedUserId: 'missing-user' }, cookie: ada.cookie });
    assert.equal(invalid.status, 400);
    const invalidInitiative = await app.json('POST', '/api/initiatives', { body: { title: 'X', assignedUserId: 42 }, cookie: ada.cookie });
    assert.equal(invalidInitiative.status, 400);
    const invalidAgreement = await app.json('POST', '/api/agreements', { body: { title: 'X', assignedUserId: 'nope' }, cookie: ada.cookie });
    assert.equal(invalidAgreement.status, 400);

    const created = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, assignedUserId: '' }, cookie: ada.cookie });
    assert.equal(created.status, 201);
    assert.equal(created.body.opportunity.assignedUserId, '');
    assert.equal(created.body.opportunity.assignedUserName, '');
    const id = created.body.opportunity.id;

    const badPatch = await app.json('PATCH', `/api/opportunities/${id}`, { body: { assignedUserId: 'ghost' }, cookie: ada.cookie });
    assert.equal(badPatch.status, 400);
    const assigned = await app.json('PATCH', `/api/opportunities/${id}`, { body: { assignedUserId: eve.body.user.id }, cookie: ada.cookie });
    assert.equal(assigned.status, 200);
    assert.equal(assigned.body.opportunity.assignedUserId, eve.body.user.id);
    assert.equal(assigned.body.opportunity.assignedUserName, 'Eve Tester');
    const history = await app.json('GET', `/api/opportunities/${id}/events`, { cookie: ada.cookie });
    assert.ok(history.body.events.some((event) => event.action === 'updated' && event.detail.fields.includes('assigned_user_id')));
    const listed = await app.json('GET', '/api/opportunities', { cookie: bob.cookie });
    assert.equal(listed.body.opportunities.find((item) => item.id === id).assignedUserName, 'Eve Tester');

    const unassigned = await app.json('PATCH', `/api/opportunities/${id}`, { body: { assignedUserId: null }, cookie: ada.cookie });
    assert.equal(unassigned.body.opportunity.assignedUserId, '');
  });

  test('assigning another user notifies them with the entity wording; self-assignment and unassignment do not', async () => {
    const before = (await notificationsOf(bob)).notifications.length;
    const opportunity = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Oportunidad asignada', assignedUserId: bob.body.user.id }, cookie: ada.cookie });
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa asignada' }, cookie: ada.cookie });
    await app.json('PATCH', `/api/initiatives/${initiative.body.initiative.id}`, { body: { assignedUserId: bob.body.user.id }, cookie: ada.cookie });
    const agreement = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo asignado' }, cookie: ada.cookie });
    const agreementPatch = await app.json('PATCH', `/api/agreements/${agreement.body.agreement.id}`, { body: { assignedUserId: bob.body.user.id }, cookie: ada.cookie });
    assert.equal(agreementPatch.body.agreement.assignedUserName, 'Bob Builder');
    assert.equal((await app.json('GET', '/api/agreements', { cookie: ada.cookie })).body.agreements.find((item) => item.id === agreement.body.agreement.id).assignedUserId, bob.body.user.id);
    assert.equal((await app.json('GET', '/api/initiatives', { cookie: ada.cookie })).body.initiatives.find((item) => item.id === initiative.body.initiative.id).assignedUserName, 'Bob Builder');

    const inbox = await notificationsOf(bob);
    assert.equal(inbox.notifications.length, before + 3);
    assert.equal(inbox.unreadCount, before + 3);
    const [newest, middle, oldest] = inbox.notifications;
    assert.equal(oldest.message, `Ada Lovelace te ha asignado la Oportunidad ${opportunity.body.opportunity.id}: Oportunidad asignada`);
    assert.equal(middle.message, `Ada Lovelace te ha asignado la Iniciativa ${initiative.body.initiative.id}: Iniciativa asignada`);
    assert.equal(newest.message, `Ada Lovelace te ha asignado el Acuerdo Marco ${agreement.body.agreement.id}: Acuerdo asignado`);
    assert.deepEqual([newest.entityType, newest.entityId, newest.kind, newest.actorName, newest.readAt], ['agreement', agreement.body.agreement.id, 'assignment', 'Ada Lovelace', null]);

    // Re-sending the same assignee, self-assigning and unassigning never notify.
    await app.json('PATCH', `/api/agreements/${agreement.body.agreement.id}`, { body: { assignedUserId: bob.body.user.id }, cookie: ada.cookie });
    await app.json('PATCH', `/api/agreements/${agreement.body.agreement.id}`, { body: { assignedUserId: '' }, cookie: ada.cookie });
    const adaBefore = (await notificationsOf(ada)).notifications.length;
    await app.json('POST', '/api/initiatives', { body: { title: 'Propia', assignedUserId: ada.body.user.id }, cookie: ada.cookie });
    await app.json('PATCH', `/api/opportunities/${opportunity.body.opportunity.id}`, { body: { assignedUserId: ada.body.user.id }, cookie: ada.cookie });
    assert.equal((await notificationsOf(ada)).notifications.length, adaBefore);
    assert.equal((await notificationsOf(bob)).notifications.length, before + 3);
  });

  test('converting an initiative notifies the assignee of the new opportunity', async () => {
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Para convertir' }, cookie: ada.cookie });
    const converted = await app.json('POST', `/api/initiatives/${initiative.body.initiative.id}/convert`, {
      body: { ...OPPORTUNITY_PAYLOAD, title: 'Convertida', assignedUserId: eve.body.user.id }, cookie: ada.cookie,
    });
    assert.equal(converted.status, 201);
    const inbox = await notificationsOf(eve);
    assert.equal(inbox.notifications[0].message, `Ada Lovelace te ha asignado la Oportunidad ${converted.body.opportunity.id}: Convertida`);
  });

  test('users can only read and mark their own notifications', async () => {
    const anonymous = await app.json('GET', '/api/notifications');
    assert.equal(anonymous.status, 401);
    const bobInbox = await notificationsOf(bob);
    const target = bobInbox.notifications.find((item) => !item.readAt);
    assert.ok(target);
    assert.ok(bobInbox.notifications.length <= 50);

    const foreign = await app.json('POST', `/api/notifications/${target.id}/read`, { cookie: eve.cookie });
    assert.equal(foreign.status, 404);
    await app.json('POST', '/api/notifications/read-all', { cookie: eve.cookie });
    assert.equal((await notificationsOf(bob)).notifications.find((item) => item.id === target.id).readAt, null);
    assert.equal((await notificationsOf(eve)).unreadCount, 0);
    assert.equal((await app.json('POST', '/api/notifications/missing/read', { cookie: bob.cookie })).status, 404);

    const read = await app.json('POST', `/api/notifications/${target.id}/read`, { cookie: bob.cookie });
    assert.equal(read.status, 200);
    assert.ok(read.body.notification.readAt);
    assert.equal((await notificationsOf(bob)).unreadCount, bobInbox.unreadCount - 1);

    const all = await app.json('POST', '/api/notifications/read-all', { cookie: bob.cookie });
    assert.equal(all.status, 200);
    const after = await notificationsOf(bob);
    assert.equal(after.unreadCount, 0);
    assert.ok(after.notifications.every((item) => item.readAt));
    assert.equal((await app.json('GET', '/api/notifications/read-all', { cookie: bob.cookie })).status, 405);
  });

  test('deleting a record deletes its notifications', async () => {
    const agreement = await app.json('POST', '/api/agreements', { body: { title: 'Temporal', assignedUserId: eve.body.user.id }, cookie: ada.cookie });
    const id = agreement.body.agreement.id;
    assert.ok((await notificationsOf(eve)).notifications.some((item) => item.entityId === id));
    assert.equal((await app.json('DELETE', `/api/agreements/${id}`, { cookie: ada.cookie })).status, 200);
    assert.equal((await notificationsOf(eve)).notifications.some((item) => item.entityId === id), false);
  });
});

describe('record comments with mentions', () => {
  /** @type {Awaited<ReturnType<typeof startTestServer>>} */
  let app;
  let ada;
  let bob;
  let eve;

  before(async () => {
    app = await startTestServer();
    ada = await app.register({ email: 'comments-ada@example.com', name: 'Ada Lovelace' });
    bob = await app.register({ email: 'comments-bob@example.com', name: 'Bob Builder' });
    eve = await app.register({ email: 'comments-eve@example.com', name: 'Eve Tester' });
  });

  after(async () => {
    await app.cleanup();
  });

  const mention = (user) => `@[${user.body.user.name}](${user.body.user.id})`;
  const mentionsOf = async (user) => (await app.json('GET', '/api/notifications', { cookie: user.cookie })).body.notifications.filter((item) => item.kind === 'mention');

  async function createRecords() {
    const opportunity = await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Oportunidad comentada' }, cookie: ada.cookie });
    const initiative = await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa comentada' }, cookie: ada.cookie });
    const agreement = await app.json('POST', '/api/agreements', { body: { title: 'Acuerdo comentado' }, cookie: ada.cookie });
    return {
      opportunities: opportunity.body.opportunity,
      initiatives: initiative.body.initiative,
      agreements: agreement.body.agreement,
    };
  }

  test('comments require a session and an existing record', async () => {
    const records = await createRecords();
    assert.equal((await app.json('GET', `/api/initiatives/${records.initiatives.id}/comments`)).status, 401);
    assert.equal((await app.json('POST', `/api/initiatives/${records.initiatives.id}/comments`, { body: { body: 'x' } })).status, 401);
    for (const kind of ['opportunities', 'initiatives', 'agreements']) {
      assert.equal((await app.json('GET', `/api/${kind}/missing/comments`, { cookie: ada.cookie })).status, 404, kind);
      assert.equal((await app.json('POST', `/api/${kind}/missing/comments`, { body: { body: 'Hola' }, cookie: ada.cookie })).status, 404, kind);
    }
    assert.equal((await app.json('PUT', `/api/agreements/${records.agreements.id}/comments`, { body: {}, cookie: ada.cookie })).status, 405);
    assert.equal((await app.json('PATCH', '/api/comments/missing', { body: { body: 'x' }, cookie: ada.cookie })).status, 404);
    assert.equal((await app.json('DELETE', '/api/comments/missing', { cookie: ada.cookie })).status, 404);
  });

  test('creates, lists oldest first, edits and deletes comments on the three entity types', async () => {
    const records = await createRecords();
    for (const [kind, record] of Object.entries(records)) {
      const first = await app.json('POST', `/api/${kind}/${record.id}/comments`, { body: { body: '  Primer comentario  ' }, cookie: ada.cookie });
      assert.equal(first.status, 201, kind);
      assert.equal(first.body.comment.body, 'Primer comentario');
      assert.equal(first.body.comment.userName, 'Ada Lovelace');
      assert.equal(first.body.comment.userId, ada.body.user.id);
      assert.equal(first.body.comment.edited, false);
      assert.deepEqual(first.body.comment.mentions, []);
      const second = await app.json('POST', `/api/${kind}/${record.id}/comments`, { body: { body: 'Segundo' }, cookie: bob.cookie });
      assert.equal(second.status, 201);

      const listed = await app.json('GET', `/api/${kind}/${record.id}/comments`, { cookie: eve.cookie });
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.comments.map((item) => item.body), ['Primer comentario', 'Segundo']);

      const edited = await app.json('PATCH', `/api/comments/${first.body.comment.id}`, { body: { body: 'Primer comentario editado' }, cookie: ada.cookie });
      assert.equal(edited.status, 200);
      assert.equal(edited.body.comment.body, 'Primer comentario editado');
      assert.equal(edited.body.comment.edited, true);

      assert.equal((await app.json('DELETE', `/api/comments/${second.body.comment.id}`, { cookie: bob.cookie })).status, 200);
      const after = await app.json('GET', `/api/${kind}/${record.id}/comments`, { cookie: ada.cookie });
      assert.deepEqual(after.body.comments.map((item) => [item.body, item.edited]), [['Primer comentario editado', true]]);
    }
  });

  test('only the author can edit or delete a comment', async () => {
    const { initiatives: initiative } = await createRecords();
    const created = await app.json('POST', `/api/initiatives/${initiative.id}/comments`, { body: { body: 'De Ada' }, cookie: ada.cookie });
    const id = created.body.comment.id;
    const foreignEdit = await app.json('PATCH', `/api/comments/${id}`, { body: { body: 'De Bob' }, cookie: bob.cookie });
    assert.equal(foreignEdit.status, 403);
    assert.equal(foreignEdit.body.error.code, 'forbidden');
    assert.equal((await app.json('DELETE', `/api/comments/${id}`, { cookie: bob.cookie })).status, 403);
    assert.equal((await app.json('PATCH', `/api/comments/${id}`, { body: { body: 'x' } })).status, 401);
    const listed = await app.json('GET', `/api/initiatives/${initiative.id}/comments`, { cookie: ada.cookie });
    assert.deepEqual(listed.body.comments.map((item) => [item.body, item.edited]), [['De Ada', false]]);
  });

  test('validates the body: required, trimmed, at most 4000 characters', async () => {
    const { agreements: agreement } = await createRecords();
    const url = `/api/agreements/${agreement.id}/comments`;
    for (const body of [{}, { body: '' }, { body: '   ' }, { body: 42 }, { body: 'x'.repeat(4001) }]) {
      const response = await app.json('POST', url, { body, cookie: ada.cookie });
      assert.equal(response.status, 400, JSON.stringify(body).slice(0, 40));
    }
    const longest = await app.json('POST', url, { body: { body: `  ${'x'.repeat(4000)}  ` }, cookie: ada.cookie });
    assert.equal(longest.status, 201);
    assert.equal(longest.body.comment.body.length, 4000);
    assert.equal((await app.json('PATCH', `/api/comments/${longest.body.comment.id}`, { body: { body: ' ' }, cookie: ada.cookie })).status, 400);
    assert.equal((await app.json('GET', url, { cookie: ada.cookie })).body.comments[0].body.length, 4000);
  });

  test('mentions keep only existing users and notify them, never the author', async () => {
    const { initiatives: initiative, opportunities: opportunity, agreements: agreement } = await createRecords();
    const bobBefore = (await mentionsOf(bob)).length;
    const adaBefore = (await mentionsOf(ada)).length;
    const body = `Hola ${mention(bob)}, ${mention(ada)} y @[Fantasma](ghost-user) ${mention(bob)}`;
    const created = await app.json('POST', `/api/initiatives/${initiative.id}/comments`, { body: { body }, cookie: ada.cookie });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.comment.mentions, [bob.body.user.id, ada.body.user.id]);
    assert.equal(created.body.comment.body, body);

    const bobMentions = await mentionsOf(bob);
    assert.equal(bobMentions.length, bobBefore + 1);
    assert.equal(bobMentions[0].message, `Ada Lovelace te mencionó en la Iniciativa ${initiative.id}: Iniciativa comentada`);
    assert.equal(bobMentions[0].entityType, 'initiative');
    assert.equal(bobMentions[0].entityId, initiative.id);
    assert.equal(bobMentions[0].readAt, null);
    assert.equal((await mentionsOf(ada)).length, adaBefore);

    await app.json('POST', `/api/opportunities/${opportunity.id}/comments`, { body: { body: `Mira ${mention(eve)}` }, cookie: ada.cookie });
    await app.json('POST', `/api/agreements/${agreement.id}/comments`, { body: { body: `Mira ${mention(eve)}` }, cookie: bob.cookie });
    const eveMessages = (await mentionsOf(eve)).map((item) => item.message);
    assert.ok(eveMessages.includes(`Ada Lovelace te mencionó en la Oportunidad ${opportunity.id}: Oportunidad comentada`));
    assert.ok(eveMessages.includes(`Bob Builder te mencionó en el Acuerdo Marco ${agreement.id}: Acuerdo comentado`));
  });

  test('editing notifies only newly mentioned users', async () => {
    const { opportunities: opportunity } = await createRecords();
    const created = await app.json('POST', `/api/opportunities/${opportunity.id}/comments`, { body: { body: `Hola ${mention(bob)}` }, cookie: ada.cookie });
    const id = created.body.comment.id;
    const bobBefore = (await mentionsOf(bob)).length;
    const eveBefore = (await mentionsOf(eve)).length;

    const edited = await app.json('PATCH', `/api/comments/${id}`, { body: { body: `Hola ${mention(bob)} y ${mention(eve)}` }, cookie: ada.cookie });
    assert.equal(edited.status, 200);
    assert.deepEqual(edited.body.comment.mentions, [bob.body.user.id, eve.body.user.id]);
    assert.equal((await mentionsOf(bob)).length, bobBefore);
    assert.equal((await mentionsOf(eve)).length, eveBefore + 1);

    // Editing the text again without new mentions notifies nobody.
    await app.json('PATCH', `/api/comments/${id}`, { body: { body: `Adiós ${mention(bob)} y ${mention(eve)}` }, cookie: ada.cookie });
    assert.equal((await mentionsOf(bob)).length, bobBefore);
    assert.equal((await mentionsOf(eve)).length, eveBefore + 1);
  });

  test('deleting a record deletes its comments and their mention notifications', async () => {
    const records = await createRecords();
    for (const [kind, record] of Object.entries(records)) {
      const created = await app.json('POST', `/api/${kind}/${record.id}/comments`, { body: { body: `Para ${mention(eve)}` }, cookie: ada.cookie });
      assert.equal(created.status, 201);
      assert.ok((await mentionsOf(eve)).some((item) => item.entityId === record.id), kind);
      assert.equal((await app.json('DELETE', `/api/${kind}/${record.id}`, { cookie: ada.cookie })).status, 200, kind);
      assert.equal((await mentionsOf(eve)).some((item) => item.entityId === record.id), false, kind);
      assert.equal((await app.json('PATCH', `/api/comments/${created.body.comment.id}`, { body: { body: 'x' }, cookie: ada.cookie })).status, 404, kind);
      const orphans = app.db.prepare('SELECT COUNT(*) AS count FROM entity_comments WHERE entity_id = ?').get(record.id);
      assert.equal(Number(orphans.count), 0, kind);
    }
  });
});

describe('monthly reports', () => {
  /** @type {Awaited<ReturnType<typeof startTestServer>>} */
  let app;
  let cookie;
  // A settable clock: report periods follow it, and moving it simulates the passing months.
  const clock = { value: '2026-03-10T10:00:00.000Z', now: () => new Date(clock.value) };

  before(async () => {
    app = await startTestServer({ now: clock.now });
    const registered = await app.register({ email: 'reports@example.com', name: 'Rita Reports' });
    assert.equal(registered.status, 201);
    cookie = registered.cookie;
    const created = [
      await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Staffing marzo', amount: '1.000', qaPercent: 50 }, cookie }),
      await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Ganada marzo', amount: '4.000', qaPercent: 25, stage: 'result', outcome: 'won', resolutionDate: '2026-03-20' }, cookie }),
      await app.json('POST', '/api/initiatives', { body: { title: 'Iniciativa marzo' }, cookie }),
    ];
    assert.deepEqual(created.map((response) => response.status), [201, 201, 201]);
  });

  after(async () => {
    await app.cleanup();
  });

  test('every report endpoint requires a session and only answers GET', async () => {
    for (const path of ['/api/reports/monthly?year=2026', '/api/reports/monthly-snapshots', '/api/reports/monthly-snapshots/2026-02', '/api/reports/monthly-live']) {
      assert.equal((await app.json('GET', path)).status, 401, path);
      assert.equal((await app.json('POST', path, { body: {}, cookie })).status, 405, path);
    }
  });

  test('monthly aggregates of a year: twelve months with types, results and Pipeline QE', async () => {
    const response = await app.json('GET', '/api/reports/monthly?year=2026', { cookie });
    assert.equal(response.status, 200);
    assert.equal(response.body.year, 2026);
    assert.equal(response.body.months.length, 12);
    const march = response.body.months[2];
    assert.equal(march.period, '2026-03');
    assert.deepEqual(march.opportunities, { total: 2, byType: { tender: 0, offer: 0, staffing: 2, none: 0 } });
    assert.deepEqual(march.won, { count: 1, amount: 4000, qeAmount: 1000 });
    assert.equal(march.initiativesWorked, 1);
    assert.equal(march.pipelineQeGenerated, 1500);
    assert.equal(response.body.totals.opportunities.total, 2);
    // Without a year it uses the current one; a bad year is rejected.
    assert.equal((await app.json('GET', '/api/reports/monthly', { cookie })).body.year, 2026);
    assert.equal((await app.json('GET', '/api/reports/monthly?year=abc', { cookie })).status, 400);
    assert.equal((await app.json('GET', '/api/reports/monthly?year=1999', { cookie })).status, 400);
  });

  test('the month in progress is live and nothing is stored before it ends', async () => {
    const live = await app.json('GET', '/api/reports/monthly-live', { cookie });
    assert.equal(live.status, 200);
    assert.equal(live.body.period, '2026-03');
    assert.equal(live.body.live, true);
    assert.equal(live.body.report.opportunities.created.count, 2);
    const list = await app.json('GET', '/api/reports/monthly-snapshots', { cookie });
    assert.deepEqual(list.body, { snapshots: [], currentPeriod: '2026-03' });
    assert.equal((await app.json('GET', '/api/reports/monthly-snapshots/2026-03', { cookie })).status, 404);
  });

  test('snapshots are generated lazily once the month ends and never change afterwards', async () => {
    clock.value = '2026-04-01T08:00:00.000Z';
    // Sessions last a week, so the jump in time needs a fresh login.
    const login = await app.login({ email: 'reports@example.com', password: 'password123' });
    assert.equal(login.status, 200);
    cookie = login.cookie;
    const list = await app.json('GET', '/api/reports/monthly-snapshots', { cookie });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.snapshots.map((item) => item.period), ['2026-03']);
    assert.equal(list.body.snapshots[0].generatedAt, '2026-04-01T08:00:00.000Z');
    assert.equal(list.body.currentPeriod, '2026-04');

    const first = await app.json('GET', '/api/reports/monthly-snapshots/2026-03', { cookie });
    assert.equal(first.status, 200);
    assert.equal(first.body.report.opportunities.created.count, 2);
    assert.equal(first.body.report.live, false);

    // Later data changes, and later requests, leave the stored snapshot untouched.
    clock.value = '2026-04-02T09:00:00.000Z';
    // The inactivity window is five minutes, so a one-day clock jump needs a fresh login.
    const relogin = await app.login({ email: 'reports@example.com', password: 'password123' });
    assert.equal(relogin.status, 200);
    cookie = relogin.cookie;
    const march = (await app.json('GET', '/api/opportunities', { cookie })).body.opportunities.find((item) => item.title === 'Staffing marzo');
    assert.equal((await app.json('PATCH', `/api/opportunities/${march.id}`, { body: { amount: '9.999' }, cookie })).status, 200);
    assert.equal((await app.json('POST', '/api/opportunities', { body: { ...OPPORTUNITY_PAYLOAD, title: 'Abril' }, cookie })).status, 201);
    const again = await app.json('GET', '/api/reports/monthly-snapshots/2026-03', { cookie });
    assert.deepEqual(again.body, first.body);
    assert.equal(Number(app.db.prepare('SELECT COUNT(*) AS count FROM monthly_reports').get().count), 1);

    const live = await app.json('GET', '/api/reports/monthly-live', { cookie });
    assert.equal(live.body.period, '2026-04');
    assert.equal(live.body.report.opportunities.created.count, 1);
  });

  test('a malformed period is rejected', async () => {
    assert.equal((await app.json('GET', '/api/reports/monthly-snapshots/2026-13', { cookie })).status, 400);
    assert.equal((await app.json('GET', '/api/reports/monthly-snapshots/marzo', { cookie })).status, 400);
  });
});
