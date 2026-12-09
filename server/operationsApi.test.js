import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startTestServer } from './testing.js';

// Synthetic data only.
describe('People and Proyectos API', () => {
  let app;
  let cookie;

  before(async () => {
    app = await startTestServer();
    const registered = await app.register({ email: 'people-admin@example.com', name: 'People Admin' });
    cookie = registered.cookie;
    const now = new Date().toISOString();
    const insert = app.db.prepare('INSERT INTO activity_catalog (id, name, category, l1, l3, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    insert.run('A1', 'Actividad ficticia uno', 'Funcional', '✅', '⚪', 1, now);
    insert.run('A2', 'Actividad ficticia dos', 'Strategy', '', 'Lidera', 2, now);
  });
  after(() => app.cleanup());

  const call = (method, path, body) => app.json(method, path, { body, cookie });

  test('every endpoint requires a session', async () => {
    for (const path of ['/api/talents', '/api/talent-skills', '/api/activity-catalog', '/api/assignments', '/api/training-catalog', '/api/training-plan', '/api/performance-reviews', '/api/projects']) {
      const response = await app.json('GET', path);
      assert.equal(response.status, 401, path);
    }
    assert.equal((await app.json('POST', '/api/talents', { body: { name: 'Sin sesión' } })).status, 401);
  });

  test('activity catalog lists the levels of each activity', async () => {
    const response = await call('GET', '/api/activity-catalog');
    assert.equal(response.status, 200);
    assert.equal(response.body.records.length, 2);
    assert.deepEqual(response.body.records[0].levels, { L1: '✅', L2: '', L3: '⚪', L4: '', L5: '', L6: '', L7: '' });
    assert.equal((await call('PUT', '/api/activity-catalog', {})).status, 405);
  });

  test('talents CRUD validates fields and records history', async () => {
    const missing = await call('POST', '/api/talents', { name: '  ' });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.field, 'name');
    const badCategory = await call('POST', '/api/talents', { name: 'Talento X', category: 'Jefe' });
    assert.equal(badCategory.status, 400);
    assert.equal(badCategory.body.error.field, 'category');

    const created = await call('POST', '/api/talents', { name: 'Talento Uno', location: 'Ciudad Ficticia', category: 'QA Engineer', profiles: ['No funcional', 'Funcional'] });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.category, 'QA Engineer');
    assert.deepEqual(created.body.record.profiles, ['Funcional', 'No funcional']);
    const badProfile = await call('POST', '/api/talents', { name: 'Talento Perfil', profiles: ['Ambos'] });
    assert.equal(badProfile.body.error.field, 'profiles');
    const duplicate = await call('POST', '/api/talents', { name: 'talento uno' });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.field, 'name');

    const updated = await call('PATCH', `/api/talents/${created.body.record.id}`, { profiles: ['Automatización'] });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.record.profiles, ['Automatización']);
    assert.equal(updated.body.record.location, 'Ciudad Ficticia');
    const events = app.db.prepare("SELECT action FROM entity_events WHERE entity_type = 'talent' AND entity_id = ? ORDER BY id").all(created.body.record.id);
    assert.deepEqual(events.map((row) => row.action), ['created', 'updated']);

    const removed = await call('DELETE', `/api/talents/${created.body.record.id}`);
    assert.equal(removed.status, 200);
    assert.equal((await call('PATCH', `/api/talents/${created.body.record.id}`, { name: 'X' })).status, 404);
  });

  test('talent name parts persist on create and edit while preserving the composed legacy name', async () => {
    const optionalSecondSurname = await call('POST', '/api/talents', { name: 'García, Ana', firstName: 'Ana', lastName: 'García' });
    assert.equal(optionalSecondSurname.status, 201);
    assert.equal(optionalSecondSurname.body.record.secondLastName, '');
    assert.equal(optionalSecondSurname.body.record.name, 'García, Ana');

    const created = await call('POST', '/api/talents', {
      name: 'García, López, Ana', firstName: 'Ana', lastName: 'García', secondLastName: 'López',
    });
    assert.equal(created.status, 201);
    assert.deepEqual([created.body.record.firstName, created.body.record.lastName, created.body.record.secondLastName], ['Ana', 'García', 'López']);
    assert.equal(created.body.record.name, 'García, López, Ana');

    const edited = await call('PATCH', `/api/talents/${created.body.record.id}`, {
      name: 'Ruiz, Pérez, María', firstName: 'María', lastName: 'Ruiz', secondLastName: 'Pérez',
    });
    assert.equal(edited.status, 200);
    assert.deepEqual([edited.body.record.name, edited.body.record.firstName, edited.body.record.lastName, edited.body.record.secondLastName], ['Ruiz, Pérez, María', 'María', 'Ruiz', 'Pérez']);
  });

  test('talents belong to several LoBs and towers with one main tower', async () => {
    const person = (await call('POST', '/api/people', { name: 'Responsable Talento' })).body.record;
    const lobA = (await call('POST', '/api/lobs', { name: 'LoB Talento A' })).body.record;
    const lobB = (await call('POST', '/api/lobs', { name: 'LoB Talento B' })).body.record;
    const towerA = (await call('POST', '/api/towers', { name: 'Tower Talento A', responsibleId: person.id })).body.record;
    const towerB = (await call('POST', '/api/towers', { name: 'Tower Talento B', responsibleId: person.id })).body.record;

    const badLob = await call('POST', '/api/talents', { name: 'Talento Org', lobIds: ['nope'] });
    assert.equal(badLob.status, 400);
    assert.equal(badLob.body.error.field, 'lobIds');
    const noPrimary = await call('POST', '/api/talents', { name: 'Talento Org', towerIds: [towerA.id, towerB.id] });
    assert.equal(noPrimary.status, 400);
    assert.equal(noPrimary.body.error.field, 'primaryTowerId');
    const foreignPrimary = await call('POST', '/api/talents', { name: 'Talento Org', towerIds: [towerA.id], primaryTowerId: towerB.id });
    assert.equal(foreignPrimary.body.error.field, 'primaryTowerId');

    const created = await call('POST', '/api/talents', { name: 'Talento Org', lobIds: [lobB.id, lobA.id], towerIds: [towerB.id, towerA.id], primaryTowerId: towerB.id });
    assert.equal(created.status, 201);
    const talentId = created.body.record.id;
    assert.deepEqual(created.body.record.lobNames, ['LoB Talento A', 'LoB Talento B']);
    assert.deepEqual(created.body.record.towerIds, [towerA.id, towerB.id]);
    assert.equal(created.body.record.primaryTowerName, 'Tower Talento B');
    const listed = (await call('GET', '/api/talents')).body.records.find((row) => row.id === talentId);
    assert.deepEqual(listed.towerNames, ['Tower Talento A', 'Tower Talento B']);

    for (const path of [`/api/towers/${towerA.id}`, `/api/lobs/${lobA.id}`]) {
      const response = await call('DELETE', path);
      assert.equal(response.status, 409, path);
      assert.match(response.body.error.message, /1 talento/);
    }

    // Dropping the main tower from the list without choosing another one is rejected.
    const orphan = await call('PATCH', `/api/talents/${talentId}`, { towerIds: [towerA.id] });
    assert.equal(orphan.body.error.field, 'primaryTowerId');
    const moved = await call('PATCH', `/api/talents/${talentId}`, { towerIds: [towerA.id], primaryTowerId: towerA.id });
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.body.record.towerIds, [towerA.id]);
    // Fields left out of a PATCH keep their stored relations.
    const renamed = await call('PATCH', `/api/talents/${talentId}`, { location: 'Ciudad Org' });
    assert.deepEqual(renamed.body.record.lobIds.length, 2);
    assert.equal(renamed.body.record.primaryTowerId, towerA.id);
    const events = app.db.prepare("SELECT detail FROM entity_events WHERE entity_type = 'talent' AND entity_id = ? AND action = 'updated' ORDER BY id").all(talentId);
    assert.deepEqual(JSON.parse(events[0].detail).fields, ['primaryTowerId', 'towerIds']);

    assert.equal((await call('DELETE', `/api/towers/${towerB.id}`)).status, 200);
    const cleared = await call('PATCH', `/api/talents/${talentId}`, { lobIds: [], towerIds: [], primaryTowerId: '' });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.body.record.towerIds, []);
    assert.equal(cleared.body.record.primaryTowerId, null);
    assert.equal((await call('DELETE', `/api/towers/${towerA.id}`)).status, 200);

    assert.equal((await call('PATCH', `/api/talents/${talentId}`, { lobIds: [lobA.id] })).status, 200);
    assert.equal((await call('DELETE', `/api/talents/${talentId}`)).status, 200);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM talent_lobs WHERE talent_id = ?').get(talentId).count, 0);
    assert.equal((await call('DELETE', `/api/lobs/${lobA.id}`)).status, 200);
  });

  test('talent skills reference a talent and a catalog activity with levels 1..4', async () => {
    const talent = (await call('POST', '/api/talents', { name: 'Talento Skills' })).body.record;
    const noActivity = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: 'nope', currentLevel: 2 });
    assert.equal(noActivity.status, 400);
    assert.equal(noActivity.body.error.field, 'activityId');
    const badLevel = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: 'A1', currentLevel: 5 });
    assert.equal(badLevel.status, 400);
    assert.equal(badLevel.body.error.field, 'currentLevel');
    const badCareer = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: 'A1', currentLevel: 2, careerLevel: 'L9' });
    assert.equal(badCareer.body.error.field, 'careerLevel');

    const created = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: 'A1', currentLevel: 2, targetLevel: 4, certificate: 'Cert ficticio', careerLevel: 'L3' });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.talentName, 'Talento Skills');
    assert.equal(created.body.record.activityName, 'Actividad ficticia uno');
    assert.equal(created.body.record.activityCategory, 'Funcional');
    assert.equal(created.body.record.targetLevel, 4);
    const duplicate = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: 'A1', currentLevel: 1 });
    assert.equal(duplicate.status, 409);

    const blocked = await call('DELETE', `/api/talents/${talent.id}`);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /1 competencia/);

    assert.equal((await call('DELETE', `/api/talent-skills/${created.body.record.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/talents/${talent.id}`)).status, 200);
  });

  test('assignments validate the percentage and block deleting referenced masters', async () => {
    const talent = (await call('POST', '/api/talents', { name: 'Talento Asignado' })).body.record;
    const person = (await call('POST', '/api/people', { name: 'Responsable Ficticio' })).body.record;
    const tower = (await call('POST', '/api/towers', { name: 'Tower Ficticia', responsibleId: person.id })).body.record;
    const lob = (await call('POST', '/api/lobs', { name: 'LoB Ficticia' })).body.record;
    const client = (await call('POST', '/api/clients', { name: 'Cliente Ficticio' })).body.record;

    const missing = await call('POST', '/api/assignments', { talentId: talent.id });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.field, 'percentage');
    const tooHigh = await call('POST', '/api/assignments', { talentId: talent.id, percentage: 120 });
    assert.equal(tooHigh.body.error.field, 'percentage');
    const noTalent = await call('POST', '/api/assignments', { percentage: 10 });
    assert.equal(noTalent.body.error.field, 'talentId');

    const first = await call('POST', '/api/assignments', { talentId: talent.id, towerId: tower.id, lobId: lob.id, clientId: client.id, percentage: '62,5' });
    assert.equal(first.status, 201);
    assert.equal(first.body.record.percentage, 62.5);
    assert.equal(first.body.record.towerName, 'Tower Ficticia');
    assert.equal(first.body.record.clientName, 'Cliente Ficticio');
    // Completed allocations are historical and do not consume concurrent capacity.
    assert.equal((await call('POST', '/api/assignments', { talentId: talent.id, percentage: 50, completedDate: '2026-01-01' })).status, 201);

    for (const [path, pattern] of [[`/api/towers/${tower.id}`, /1 asignación de talento/], [`/api/lobs/${lob.id}`, /1 asignación de talento/], [`/api/clients/${client.id}`, /1 asignación de talento/]]) {
      const response = await call('DELETE', path);
      assert.equal(response.status, 409, path);
      assert.match(response.body.error.message, pattern);
    }
    const talentBlocked = await call('DELETE', `/api/talents/${talent.id}`);
    assert.match(talentBlocked.body.error.message, /2 asignaciones/);

    const cleared = await call('PATCH', `/api/assignments/${first.body.record.id}`, { towerId: '', lobId: '', clientId: '' });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.record.towerId, null);
    assert.equal((await call('DELETE', `/api/towers/${tower.id}`)).status, 200);
  });

  test('assignment capacity is limited to 100% concurrent allocation per talent', async () => {
    const createTalent = async (name) => (await call('POST', '/api/talents', { name })).body.record;
    const createAssignment = (talentId, values) => call('POST', '/api/assignments', { talentId, percentage: 100, ...values });
    const expectCapacityExceeded = (response) => {
      assert.equal(response.status, 422);
      assert.deepEqual(response.body, {
        error: {
          code: 'assignment_capacity_exceeded',
          message: 'La asignación supera el 100 % de dedicación en fechas coincidentes.',
          field: 'percentage',
        },
      });
    };

    const concurrentTalent = await createTalent('Talento Capacidad Concurrente');
    const first = await createAssignment(concurrentTalent.id, { percentage: 60, startDate: '2026-01-01', endDate: '2026-01-10' });
    assert.equal(first.status, 201);
    const exactlyOneHundred = await createAssignment(concurrentTalent.id, { percentage: 40, startDate: '2026-01-10', endDate: '2026-01-20' });
    assert.equal(exactlyOneHundred.status, 201, 'inclusive overlap at exactly 100% is allowed');
    expectCapacityExceeded(await createAssignment(concurrentTalent.id, { percentage: 0.01, startDate: '2026-01-10', endDate: '2026-01-11' }));
    expectCapacityExceeded(await createAssignment(concurrentTalent.id, { percentage: 100.01, startDate: '2027-01-01', endDate: '2027-01-02' }));
    const listedAssignments = await call('GET', '/api/assignments');
    assert.equal(listedAssignments.status, 200);
    assert.equal(listedAssignments.body.records.filter((item) => item.talentId === concurrentTalent.id).length, 2, 'rejected creates leave no rows behind');

    const otherTalent = await createTalent('Talento Capacidad Independiente');
    assert.equal((await createAssignment(otherTalent.id, { startDate: '2026-01-10', endDate: '2026-01-10' })).status, 201, 'a different talent has an independent limit');

    const sequentialTalent = await createTalent('Talento Capacidad Secuencial');
    assert.equal((await createAssignment(sequentialTalent.id, { startDate: '2026-01-01', endDate: '2026-01-10' })).status, 201);
    assert.equal((await createAssignment(sequentialTalent.id, { startDate: '2026-01-11', endDate: '2026-01-20' })).status, 201, 'non-overlapping periods may each be 100%');

    const openTalent = await createTalent('Talento Capacidad Fecha Abierta');
    assert.equal((await createAssignment(openTalent.id, { percentage: 60, endDate: '2026-01-10' })).status, 201);
    expectCapacityExceeded(await createAssignment(openTalent.id, { percentage: 41, startDate: '2026-01-10' }));

    const completedTalent = await createTalent('Talento Capacidad Finalizada');
    assert.equal((await createAssignment(completedTalent.id, { completedDate: '2026-01-01', startDate: '2026-01-01', endDate: '2026-01-20' })).status, 201);
    assert.equal((await createAssignment(completedTalent.id, { startDate: '2026-01-01', endDate: '2026-01-20' })).status, 201, 'completed rows are excluded');

    const expiredTalent = await createTalent('Talento Capacidad Vencida');
    assert.equal((await createAssignment(expiredTalent.id, { endDate: '2025-12-31' })).status, 201);
    assert.equal((await createAssignment(expiredTalent.id, { startDate: '2026-01-01' })).status, 201, 'expired rows do not overlap a later allocation');

    const updateTalent = await createTalent('Talento Capacidad Edición');
    const editable = await createAssignment(updateTalent.id, { percentage: 60, startDate: '2026-02-01', endDate: '2026-02-10' });
    const updatedSelf = await call('PATCH', `/api/assignments/${editable.body.record.id}`, { percentage: 100 });
    assert.equal(updatedSelf.status, 200, 'an update does not count the existing row twice');
    assert.equal(updatedSelf.body.record.percentage, 100);

    const movingTalent = await createTalent('Talento Capacidad Movimiento');
    assert.equal((await createAssignment(movingTalent.id, { percentage: 60, startDate: '2026-03-01', endDate: '2026-03-10' })).status, 201);
    const movable = await createAssignment(movingTalent.id, { percentage: 50, startDate: '2026-03-11', endDate: '2026-03-20' });
    expectCapacityExceeded(await call('PATCH', `/api/assignments/${movable.body.record.id}`, { startDate: '2026-03-10' }));
    const afterRejectedMove = (await call('GET', '/api/assignments')).body.records.find((item) => item.id === movable.body.record.id);
    assert.equal(afterRejectedMove.startDate, '2026-03-11', 'rejected updates preserve the stored range');

    const lifecycleTalent = await createTalent('Talento Capacidad Reapertura');
    assert.equal((await createAssignment(lifecycleTalent.id, { percentage: 50, startDate: '2026-04-01', endDate: '2026-04-10' })).status, 201);
    const completed = await createAssignment(lifecycleTalent.id, { percentage: 60, startDate: '2026-04-01', endDate: '2026-04-10', completedDate: '2026-04-11' });
    expectCapacityExceeded(await call('PATCH', `/api/assignments/${completed.body.record.id}`, { completedDate: '' }));

    const completingTalent = await createTalent('Talento Capacidad Finalización');
    assert.equal((await createAssignment(completingTalent.id, { percentage: 50, startDate: '2026-05-01', endDate: '2026-05-10' })).status, 201);
    const toComplete = await createAssignment(completingTalent.id, { percentage: 50, startDate: '2026-05-11', endDate: '2026-05-20' });
    const completedUpdate = await call('PATCH', `/api/assignments/${toComplete.body.record.id}`, { startDate: '2026-05-10', completedDate: '2026-05-21' });
    assert.equal(completedUpdate.status, 200, 'completing a row skips active-capacity validation');
    assert.equal(completedUpdate.body.record.completedDate, '2026-05-21');
  });

  test('training catalog and plan link courses, accept free text and guard deletes', async () => {
    const badUrl = await call('POST', '/api/training-catalog', { name: 'Curso con enlace', url: 'javascript:alert(1)' });
    assert.equal(badUrl.body.error.field, 'url');
    const course = await call('POST', '/api/training-catalog', { name: 'Curso Ficticio', family: 'QA', estimatedHours: '24', validityMonths: 36 });
    assert.equal(course.status, 201);
    assert.equal(course.body.record.estimatedHours, 24);
    const talent = (await call('POST', '/api/talents', { name: 'Talento Formación' })).body.record;

    const noCourse = await call('POST', '/api/training-plan', { talentId: talent.id });
    assert.equal(noCourse.status, 400);
    assert.equal(noCourse.body.error.field, 'courseName');
    const badDate = await call('POST', '/api/training-plan', { talentId: talent.id, courseName: 'Libre', startDate: '31/12/2026' });
    assert.equal(badDate.body.error.field, 'startDate');

    const linked = await call('POST', '/api/training-plan', {
      talentId: talent.id, courseId: course.body.record.id, courseName: 'ignorado', dedicatedHours: '10,5', progress: '150 %', status: 'En curso', startDate: '2026-08-03',
    });
    assert.equal(linked.status, 201);
    assert.equal(linked.body.record.courseLabel, 'Curso Ficticio');
    assert.equal(linked.body.record.dedicatedHours, 10.5);
    assert.equal(linked.body.record.progress, 150);
    assert.equal(linked.body.record.talentName, 'Talento Formación');

    const free = await call('POST', '/api/training-plan', { talentId: talent.id, courseName: 'Curso libre ficticio' });
    assert.equal(free.status, 201);
    assert.equal(free.body.record.courseId, null);
    assert.equal(free.body.record.courseLabel, 'Curso libre ficticio');

    const blocked = await call('DELETE', `/api/training-catalog/${course.body.record.id}`);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /1 fila del plan de formación/);

    const unlinked = await call('PATCH', `/api/training-plan/${linked.body.record.id}`, { courseId: '', courseName: 'Otro curso libre' });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.body.record.courseLabel, 'Otro curso libre');
    assert.equal((await call('DELETE', `/api/training-catalog/${course.body.record.id}`)).status, 200);
    const list = await call('GET', '/api/training-plan');
    assert.equal(list.body.records.length, 2);
  });

  test('training plan rows carry the catalog type and category that split Formación from Cursos', async () => {
    const certification = (await call('POST', '/api/training-catalog', { name: 'Cert Oficial Ficticia', types: 'Certificación oficial', istqbCategory: 'Foundation' })).body.record;
    const internal = (await call('POST', '/api/training-catalog', { name: 'Curso Interno Ficticio', types: 'Formación', provider: 'Interno' })).body.record;
    const talent = (await call('POST', '/api/talents', { name: 'Talento Tipos' })).body.record;
    const certRow = (await call('POST', '/api/training-plan', { talentId: talent.id, courseId: certification.id })).body.record;
    const courseRow = (await call('POST', '/api/training-plan', { talentId: talent.id, courseId: internal.id })).body.record;
    const freeRow = (await call('POST', '/api/training-plan', { talentId: talent.id, courseName: 'Taller libre' })).body.record;
    assert.equal(certRow.catalogCourseTypes, 'Certificación oficial');
    assert.equal(certRow.catalogCourseCategory, 'Foundation');
    assert.equal(courseRow.catalogCourseTypes, 'Formación');
    assert.equal(freeRow.catalogCourseTypes, null);
    const listed = (await call('GET', '/api/training-plan')).body.records.find((row) => row.id === courseRow.id);
    assert.equal(listed.catalogCourseTypes, 'Formación');
  });

  test('training catalog stores description, approximate price and "No expira" (which clears the validity)', async () => {
    const created = await call('POST', '/api/training-catalog', { name: 'Cert Sin Caducidad', validityMonths: '36', noExpiry: true, description: 'Texto ficticio', approxPrice: '165,5' });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.noExpiry, true);
    assert.equal(created.body.record.validityMonths, null);
    assert.equal(created.body.record.description, 'Texto ficticio');
    assert.equal(created.body.record.approxPrice, 165.5);
    const updated = await call('PATCH', `/api/training-catalog/${created.body.record.id}`, { noExpiry: false, validityMonths: '24' });
    assert.equal(updated.body.record.noExpiry, false);
    assert.equal(updated.body.record.validityMonths, 24);
    const bad = await call('POST', '/api/training-catalog', { name: 'Cert Mala', noExpiry: 'quizá' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.field, 'noExpiry');
  });

  test('talent certifications link a talent and a catalog certification and guard both deletes', async () => {
    const talent = (await call('POST', '/api/talents', { name: 'Talento Certificado' })).body.record;
    const course = (await call('POST', '/api/training-catalog', { name: 'Cert Ficticia CT', istqbCategory: 'Foundation', validityMonths: '12' })).body.record;
    const missing = await call('POST', '/api/talent-certifications', { talentId: talent.id });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.field, 'courseId');
    const created = await call('POST', '/api/talent-certifications', { talentId: talent.id, courseId: course.id, obtainedDate: '2025-03-10', obtainedYear: '2020', renewalDate: '2026-12-31' });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.status, 'Obtenida');
    assert.equal(created.body.record.obtainedYear, 2025, 'the date year wins');
    assert.equal(created.body.record.renewalDate, '2026-12-31');
    assert.equal(created.body.record.courseName, 'Cert Ficticia CT');
    assert.equal(created.body.record.validityMonths, 12);
    const badRenewal = await call('PATCH', `/api/talent-certifications/${created.body.record.id}`, { renewalDate: '2026-02-30' });
    assert.equal(badRenewal.status, 400);
    assert.equal(badRenewal.body.error.field, 'renewalDate');
    const duplicate = await call('POST', '/api/talent-certifications', { talentId: talent.id, courseId: course.id, status: 'Pendiente' });
    assert.equal(duplicate.status, 409);
    const badStatus = await call('PATCH', `/api/talent-certifications/${created.body.record.id}`, { status: 'Caducada' });
    assert.equal(badStatus.status, 400);

    const talentLinks = await call('GET', `/api/talents/${talent.id}/links`);
    assert.equal(talentLinks.body.blocked, true);
    assert.match(talentLinks.body.message, /1 certificación/);
    assert.equal((await call('DELETE', `/api/training-catalog/${course.id}`)).status, 409);
    assert.equal((await call('DELETE', `/api/talent-certifications/${created.body.record.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/talents/${talent.id}`)).status, 200);
  });

  test('training strategies keep one row per year with validated line items', async () => {
    const created = await call('POST', '/api/training-strategies', {
      year: '2031', title: 'Estrategia ficticia',
      businessCase: [{ concept: 'Objetivo', detail: 'Detalle' }, { concept: '', detail: '' }],
      investmentLines: [{ line: 'Línea A', priority: 'Alta', unitPrice: '200', vouchers: 3 }],
      categoryTargets: [{ category: 'Foundation', target: '10' }],
      strategicAxes: [{ axis: 'Eje', decision: 'Decisión' }],
      conclusions: ['Una', '  '],
    });
    assert.equal(created.status, 201);
    const record = created.body.record;
    assert.deepEqual(record.businessCase, [{ concept: 'Objetivo', detail: 'Detalle' }], 'empty rows are dropped');
    assert.deepEqual(record.investmentLines, [{ line: 'Línea A', priority: 'Alta', unitPrice: 200, vouchers: 3 }]);
    assert.deepEqual(record.categoryTargets, [{ category: 'Foundation', target: 10 }]);
    assert.deepEqual(record.conclusions, ['Una']);
    const duplicate = await call('POST', '/api/training-strategies', { year: 2031 });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error.field, 'year');
    const badLine = await call('PATCH', `/api/training-strategies/${record.id}`, { investmentLines: [{ line: '', unitPrice: 5 }] });
    assert.equal(badLine.status, 400);
    assert.equal(badLine.body.error.field, 'investmentLines');
    const badNumber = await call('PATCH', `/api/training-strategies/${record.id}`, { investmentLines: [{ line: 'X', unitPrice: 'mucho' }] });
    assert.equal(badNumber.status, 400);
    const updated = await call('PATCH', `/api/training-strategies/${record.id}`, { investmentNote: 'Nota nueva' });
    assert.equal(updated.body.record.investmentNote, 'Nota nueva');
    assert.deepEqual(updated.body.record.investmentLines, record.investmentLines);
    assert.equal((await call('DELETE', `/api/training-strategies/${record.id}`)).status, 200);
  });

  test('projects CRUD keeps testing scope as a list and only accepts http(s) URLs', async () => {
    const missing = await call('POST', '/api/projects', { version: '1' });
    assert.equal(missing.body.error.field, 'applicationName');
    const badUrl = await call('POST', '/api/projects', { applicationName: 'App', projectUrl: 'ftp://example.com' });
    assert.equal(badUrl.body.error.field, 'projectUrl');
    const badScope = await call('POST', '/api/projects', { applicationName: 'App', testingScope: 'API' });
    assert.equal(badScope.body.error.field, 'testingScope');

    const created = await call('POST', '/api/projects', {
      applicationName: 'App Ficticia', code: '42', testingScope: ['API', 'E2E', 'api'], projectUrl: 'https://example.com/app', qaEntryDate: '2026-08-03', riskLevel: 'High',
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.record.testingScope, ['API', 'E2E']);
    const updated = await call('PATCH', `/api/projects/${created.body.record.id}`, { testingScope: [], status: 'Done' });
    assert.deepEqual(updated.body.record.testingScope, []);
    assert.equal(updated.body.record.status, 'Done');
    assert.equal((await call('DELETE', `/api/projects/${created.body.record.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/projects/${created.body.record.id}`)).status, 404);
    assert.equal((await call('PUT', '/api/projects', {})).status, 405);
  });

  test('projects store NAQ and delivery target in Spanish, translating legacy English values', async () => {
    const created = await call('POST', '/api/projects', { applicationName: 'App NAQ', naq: 'High', deliveryTarget: 'Integrated', projectType: 'Nuevo desarrollo' });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.naq, 'Alto');
    assert.equal(created.body.record.deliveryTarget, 'Integrado');
    const updated = await call('PATCH', `/api/projects/${created.body.record.id}`, { naq: 'bajo', deliveryTarget: 'Continuo' });
    assert.equal(updated.body.record.naq, 'Bajo');
    assert.equal(updated.body.record.deliveryTarget, 'Continuo');
    await call('DELETE', `/api/projects/${created.body.record.id}`);
  });

  test('NAQ and delivery projects persist service links, preserve historical assignments, and guard service deletion', async () => {
    const currentYear = (await call('GET', '/api/service-years')).body.currentYear;
    const ensureYear = async (year) => {
      const listed = (await call('GET', '/api/service-years')).body.years;
      if (!listed.some((item) => item.year === year)) assert.equal((await call('POST', '/api/service-years', { year })).status, 201);
    };
    await ensureYear(currentYear - 1);
    const current = (await call('POST', '/api/services', { name: 'Project service current', year: currentYear })).body.record;
    const historical = (await call('POST', '/api/services', { name: 'Project service historical', year: currentYear - 1 })).body.record;
    const inactive = (await call('POST', '/api/services', { name: 'Project service inactive', year: currentYear })).body.record;
    await call('PATCH', `/api/services/${inactive.id}`, { active: false });

    const naq = await call('POST', '/api/projects', { applicationName: 'Application with services', serviceIds: [current.id, current.id] });
    assert.equal(naq.status, 201);
    assert.deepEqual(naq.body.record.serviceIds, [current.id]);
    assert.deepEqual(naq.body.record.services.map(({ id, name, year }) => [id, name, year]), [[current.id, current.name, currentYear]]);
    app.db.prepare('INSERT INTO project_services (project_id, service_id) VALUES (?, ?)').run(naq.body.record.id, historical.id);

    const client = (await call('POST', '/api/clients', { name: 'Project service client' })).body.record;
    const delivery = await call('POST', '/api/delivery-projects', { name: 'Delivery project with services', clientId: client.id, serviceIds: [current.id, current.id] });
    assert.equal(delivery.status, 201);
    assert.deepEqual(delivery.body.record.serviceIds, [current.id]);
    assert.deepEqual(delivery.body.record.serviceNames, [current.name]);
    app.db.prepare('INSERT INTO delivery_project_services (delivery_project_id, service_id) VALUES (?, ?)').run(delivery.body.record.id, historical.id);

    const naqListed = await call('GET', '/api/projects');
    assert.deepEqual(naqListed.body.records.find((item) => item.id === naq.body.record.id).serviceIds.sort(), [current.id, historical.id].sort());
    const deliveryListed = await call('GET', '/api/delivery-projects');
    assert.deepEqual(deliveryListed.body.records.find((item) => item.id === delivery.body.record.id).serviceIds.sort(), [current.id, historical.id].sort());

    await call('PATCH', `/api/services/${current.id}`, { active: false });
    for (const [resource, record] of [['projects', naq.body.record], ['delivery-projects', delivery.body.record]]) {
      const kept = await call('PATCH', `/api/${resource}/${record.id}`, { serviceIds: [current.id, historical.id, current.id] });
      assert.equal(kept.status, 200);
      assert.deepEqual(kept.body.record.serviceIds.sort(), [current.id, historical.id].sort());
      assert.equal((await call('POST', `/api/${resource}`, resource === 'projects'
        ? { applicationName: 'Rejected historical assignment', serviceIds: [historical.id] }
        : { name: 'Rejected historical delivery assignment', clientId: client.id, serviceIds: [historical.id] })).status, 400);
      assert.equal((await call('POST', `/api/${resource}`, resource === 'projects'
        ? { applicationName: 'Rejected inactive assignment', serviceIds: [inactive.id] }
        : { name: 'Rejected inactive delivery assignment', clientId: client.id, serviceIds: [inactive.id] })).status, 400);
    }

    const blocked = await call('DELETE', `/api/services/${historical.id}`);
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error.message, /1 aplicación NAQ y 1 proyecto/);
    assert.equal((await call('DELETE', `/api/services/${current.id}`)).status, 409);
    await call('PATCH', `/api/projects/${naq.body.record.id}`, { serviceIds: [current.id] });
    assert.match((await call('DELETE', `/api/services/${historical.id}`)).body.error.message, /1 proyecto/);
    app.db.prepare('INSERT INTO project_services (project_id, service_id) VALUES (?, ?)').run(naq.body.record.id, historical.id);
    await call('PATCH', `/api/delivery-projects/${delivery.body.record.id}`, { serviceIds: [current.id] });
    assert.match((await call('DELETE', `/api/services/${historical.id}`)).body.error.message, /1 aplicación NAQ/);
    await call('PATCH', `/api/projects/${naq.body.record.id}`, { serviceIds: [] });
    assert.equal((await call('DELETE', `/api/services/${historical.id}`)).status, 200);
  });

  test('delivery projects CRUD validates references, keeps Workspace links and guards masters', async () => {
    const person = (await call('POST', '/api/people', { name: 'Responsable Proyecto' })).body.record;
    const client = (await call('POST', '/api/clients', { name: 'Cliente Proyecto' })).body.record;
    const tower = (await call('POST', '/api/towers', { name: 'Tower Proyecto', responsibleId: person.id })).body.record;
    const talent = (await call('POST', '/api/talents', { name: 'Talento Proyecto' })).body.record;

    const missingClient = await call('POST', '/api/delivery-projects', { name: 'Proyecto X' });
    assert.equal(missingClient.status, 400);
    assert.equal(missingClient.body.error.field, 'clientId');
    const badStatus = await call('POST', '/api/delivery-projects', { name: 'Proyecto X', clientId: client.id, status: 'Hecho' });
    assert.equal(badStatus.body.error.field, 'status');
    const badDates = await call('POST', '/api/delivery-projects', { name: 'Proyecto X', clientId: client.id, startDate: '2026-05-01', endDate: '2026-04-01' });
    assert.equal(badDates.body.error.field, 'endDate');
    const badLink = await call('POST', '/api/delivery-projects', { name: 'Proyecto X', clientId: client.id, links: [{ title: 'Mal', url: 'javascript:alert(1)' }] });
    assert.equal(badLink.status, 400);

    const badDeliveryType = await call('POST', '/api/delivery-projects', { name: 'Proyecto X', clientId: client.id, deliveryType: 'Externo' });
    assert.equal(badDeliveryType.body.error.field, 'deliveryType');
    const created = await call('POST', '/api/delivery-projects', {
      name: 'Proyecto Ficticio', clientId: client.id, towerId: tower.id, talentId: talent.id, deliveryType: 'Otra LOB',
      nextActionDate: '2026-08-15', links: [{ title: 'Carpeta', url: 'https://example.com/carpeta' }],
    });
    assert.equal(created.status, 201);
    const record = created.body.record;
    assert.equal(record.status, 'Planificado');
    assert.equal(record.deliveryType, 'Otra LOB');
    assert.equal(record.clientName, 'Cliente Proyecto');
    assert.equal(record.towerName, 'Tower Proyecto');
    assert.equal(record.talentName, 'Talento Proyecto');
    assert.deepEqual(record.links.map((link) => [link.title, link.url]), [['Carpeta', 'https://example.com/carpeta']]);

    const kept = await call('PATCH', `/api/delivery-projects/${record.id}`, { status: 'En curso' });
    assert.equal(kept.body.record.status, 'En curso');
    assert.equal(kept.body.record.links.length, 1);
    const relinked = await call('PATCH', `/api/delivery-projects/${record.id}`, { links: [] });
    assert.deepEqual(relinked.body.record.links, []);
    const events = app.db.prepare("SELECT detail FROM entity_events WHERE entity_type = 'delivery_project' AND entity_id = ? AND action = 'updated' ORDER BY id").all(record.id);
    assert.deepEqual(JSON.parse(events.at(-1).detail).fields, ['links']);
    const list = await call('GET', '/api/delivery-projects');
    assert.equal(list.body.records.find((item) => item.id === record.id).name, 'Proyecto Ficticio');

    const milestone = (await call('POST', `/api/delivery-projects/${record.id}/milestones`, { title: 'Go live', dueDate: '2026-09-01' })).body.milestone;
    assert.equal(milestone.projectId, record.id);
    assert.equal(milestone.dueDate, '2026-09-01');
    assert.equal(milestone.completed, false);
    assert.equal((await call('GET', `/api/delivery-projects/${record.id}/milestones`)).body.milestones.length, 1);
    assert.equal((await call('GET', '/api/project-milestones')).body.milestones[0].title, 'Go live');
    const completedMilestone = await call('PATCH', `/api/milestones/${milestone.id}`, { completed: true });
    assert.equal(completedMilestone.body.milestone.completed, true);
    assert.ok(completedMilestone.body.milestone.completedAt);
    assert.equal((await call('GET', '/api/project-milestones')).body.milestones[0].completed, true);
    const reopenedMilestone = await call('PATCH', `/api/milestones/${milestone.id}`, { completed: false });
    assert.equal(reopenedMilestone.body.milestone.completed, false);
    assert.equal(reopenedMilestone.body.milestone.completedAt, '');
    const note = await call('POST', `/api/delivery-projects/${record.id}/actions`, { text: 'Reunión de kick-off', kind: 'note' });
    assert.equal(note.status, 201);
    const action = await call('POST', `/api/delivery-projects/${record.id}/actions`, { text: 'Preparar despliegue', dueDate: '2026-08-20', milestoneId: milestone.id });
    assert.equal(action.body.action.milestoneId, milestone.id);
    assert.equal(action.body.action.milestoneTitle, 'Go live');
    assert.equal(action.body.nextActionDate, '2026-08-20');
    assert.equal((await call('PATCH', `/api/delivery-projects/${record.id}`, { nextActionDate: '2030-01-01' })).body.record.nextActionDate, '2026-08-20');
    await call('DELETE', `/api/milestones/${milestone.id}`);
    assert.equal((await call('GET', `/api/delivery-projects/${record.id}/actions`)).body.actions.find((item) => item.id === action.body.action.id).milestoneId, '');

    const blockedClient = await call('DELETE', `/api/clients/${client.id}`);
    assert.equal(blockedClient.status, 409);
    assert.match(blockedClient.body.error.message, /1 proyecto/);
    assert.equal((await call('DELETE', `/api/towers/${tower.id}`)).status, 409);
    const talentLinks = await call('GET', `/api/talents/${talent.id}/links`);
    assert.equal(talentLinks.body.blocked, true);

    await call('PATCH', `/api/delivery-projects/${record.id}`, { links: [{ title: 'Otra', url: 'https://example.com/otra' }] });
    assert.equal((await call('DELETE', `/api/delivery-projects/${record.id}`)).status, 200);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM workspace_links WHERE entity_type = 'delivery_project' AND entity_id = ?").get(record.id).count, 0);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM project_milestones WHERE project_id = ?').get(record.id).count, 0);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM record_actions WHERE entity_type = 'delivery_project' AND entity_id = ?").get(record.id).count, 0);
    assert.equal((await call('DELETE', `/api/clients/${client.id}`)).status, 200);
  });

  test('delivery projects link opportunities by immutable ID and distinguish blank EUR values from zero', async () => {
    const client = (await call('POST', '/api/clients', { name: 'Cliente vínculo oportunidad' })).body.record;
    const now = new Date().toISOString();
    const insertOpportunity = app.db.prepare(`INSERT INTO opportunities
      (id, title, account, amount, stage, tower, owner, due, number, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    insertOpportunity.run('opportunity-stable-id', 'Opportunity title context', 'Account', '0', 'prospecting', '', '', '', 'EXT-900', now, now);
    insertOpportunity.run('opportunity-archived-id', 'Archived opportunity context', 'Account', '0', 'prospecting', '', '', '', '', now, now);
    app.db.prepare('UPDATE opportunities SET archived_at = ? WHERE id = ?').run(now, 'opportunity-archived-id');

    const invalidNumberReference = await call('POST', '/api/delivery-projects', {
      name: 'Project invalid external number', clientId: client.id, opportunityId: 'EXT-900',
    });
    assert.equal(invalidNumberReference.status, 400);
    assert.equal(invalidNumberReference.body.error.field, 'opportunityId');
    const invalidId = await call('POST', '/api/delivery-projects', {
      name: 'Project invalid ID', clientId: client.id, opportunityId: 'not-an-opportunity-id',
    });
    assert.equal(invalidId.body.error.field, 'opportunityId');

    const badNegative = await call('POST', '/api/delivery-projects', {
      name: 'Project negative amount', clientId: client.id, soldAmount: '-1',
    });
    assert.equal(badNegative.body.error.field, 'soldAmount');
    const badPrecision = await call('POST', '/api/delivery-projects', {
      name: 'Project precision amount', clientId: client.id, actualCost: '1,234',
    });
    assert.equal(badPrecision.body.error.field, 'actualCost');

    const created = await call('POST', '/api/delivery-projects', {
      name: 'Project linked to archived opportunity', clientId: client.id, opportunityId: 'opportunity-archived-id',
      soldAmount: '1.234,50', actualCost: '0',
    });
    assert.equal(created.status, 201);
    const record = created.body.record;
    assert.equal(record.opportunityId, 'opportunity-archived-id');
    assert.equal(record.opportunityTitle, 'Archived opportunity context');
    assert.equal(record.soldAmount, 1234.5);
    assert.equal(record.actualCost, 0);
    assert.deepEqual({ ...app.db.prepare('SELECT opportunity_id, sold_amount, actual_cost FROM delivery_projects WHERE id = ?').get(record.id) }, {
      opportunity_id: 'opportunity-archived-id', sold_amount: 1234.5, actual_cost: 0,
    });

    const linkedById = await call('PATCH', `/api/delivery-projects/${record.id}`, { opportunityId: 'opportunity-stable-id' });
    assert.equal(linkedById.body.record.opportunityId, 'opportunity-stable-id');
    assert.equal(linkedById.body.record.opportunityNumber, 'EXT-900');
    assert.equal(linkedById.body.record.opportunityTitle, 'Opportunity title context');

    const updated = await call('PATCH', `/api/delivery-projects/${record.id}`, { soldAmount: '', actualCost: '23,45' });
    assert.equal(updated.body.record.soldAmount, null);
    assert.equal(updated.body.record.actualCost, 23.45);
    const zero = await call('PATCH', `/api/delivery-projects/${record.id}`, { soldAmount: 0 });
    assert.equal(zero.body.record.soldAmount, 0);
    assert.equal(app.db.prepare('SELECT sold_amount FROM delivery_projects WHERE id = ?').get(record.id).sold_amount, 0);

    app.db.prepare('DELETE FROM opportunities WHERE id = ?').run('opportunity-stable-id');
    const unlinked = await call('GET', '/api/delivery-projects');
    const saved = unlinked.body.records.find((item) => item.id === record.id);
    assert.equal(saved.opportunityId, null);
    assert.equal(saved.soldAmount, 0);
    await call('DELETE', `/api/delivery-projects/${record.id}`);
    await call('DELETE', `/api/clients/${client.id}`);
  });

  test('services keep Workspace links on create, edit and list, and drop them on delete', async () => {
    const badLink = await call('POST', '/api/services', { name: 'Servicio Enlaces', links: [{ title: 'X', url: 'ftp://example.com' }] });
    assert.equal(badLink.status, 400);
    const created = await call('POST', '/api/services', { name: 'Servicio Enlaces', links: [{ title: 'Ficha', url: 'https://example.com/ficha' }] });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.record.links.map((link) => link.title), ['Ficha']);
    const id = created.body.record.id;
    const renamed = await call('PATCH', `/api/services/${id}`, { description: 'Sin tocar enlaces' });
    assert.equal(renamed.body.record.links.length, 1);
    const relinked = await call('PATCH', `/api/services/${id}`, { links: [{ title: 'Ficha', url: 'https://example.com/ficha' }, { title: 'Wiki', url: 'https://example.com/wiki' }] });
    assert.deepEqual(relinked.body.record.links.map((link) => link.title), ['Ficha', 'Wiki']);
    const listed = (await call('GET', '/api/services')).body.records.find((item) => item.id === id);
    assert.deepEqual(listed.links.map((link) => link.url), ['https://example.com/ficha', 'https://example.com/wiki']);
    assert.equal((await call('DELETE', `/api/services/${id}`)).status, 200);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM workspace_links WHERE entity_type = 'service' AND entity_id = ?").get(id).count, 0);
  });

  test('talents keep a manual order that only the reorder endpoint changes', async () => {
    const names = ['Orden C', 'Orden A', 'Orden B'];
    const ids = [];
    for (const name of names) ids.push((await call('POST', '/api/talents', { name })).body.record.id);
    const listedIds = async () => (await call('GET', '/api/talents')).body.records.map((row) => row.id).filter((id) => ids.includes(id));
    // New talents go to the end, in creation order.
    assert.deepEqual(await listedIds(), ids);
    const before = app.db.prepare('SELECT updated_at FROM talents WHERE id = ?').get(ids[0]).updated_at;

    const reordered = await call('POST', '/api/talents/reorder', { ids: [ids[2], ids[0]] });
    assert.equal(reordered.status, 200);
    assert.deepEqual(reordered.body.ids.slice(0, 2), [ids[2], ids[0]]);
    const after = await listedIds();
    assert.deepEqual(after, [ids[2], ids[0], ids[1]]);
    assert.equal(app.db.prepare('SELECT updated_at FROM talents WHERE id = ?').get(ids[0]).updated_at, before);

    assert.equal((await call('POST', '/api/talents/reorder', { ids: ['nope'] })).body.error.field, 'ids');
    assert.equal((await call('POST', '/api/talents/reorder', { ids: [ids[0], ids[0]] })).status, 400);
    assert.equal((await call('GET', '/api/talents/reorder')).status, 405);
    for (const id of ids) assert.equal((await call('DELETE', `/api/talents/${id}`)).status, 200);
  });

  test('the activity catalog is editable and guarded by talent skills', async () => {
    const missing = await call('POST', '/api/activity-catalog', { category: 'X' });
    assert.equal(missing.body.error.field, 'name');
    const created = await call('POST', '/api/activity-catalog', { name: 'Actividad nueva', category: 'Funcional', l2: '✅', l4: 'Lidera' });
    assert.equal(created.status, 201);
    const activity = created.body.record;
    assert.match(activity.id, /^\d+$/);
    assert.deepEqual(activity.levels, { L1: '', L2: '✅', L3: '', L4: 'Lidera', L5: '', L6: '', L7: '' });
    const listed = (await call('GET', '/api/activity-catalog')).body.records;
    assert.equal(listed.at(-1).id, activity.id);

    const updated = await call('PATCH', `/api/activity-catalog/${activity.id}`, { l2: '', l3: '⚪' });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.record.levels.L3, '⚪');

    const talent = (await call('POST', '/api/talents', { name: 'Talento Catálogo' })).body.record;
    // "Nivel" must be configured (non-empty) for the activity.
    const unconfigured = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: activity.id, currentLevel: 1, careerLevel: 'L2' });
    assert.equal(unconfigured.status, 400);
    assert.equal(unconfigured.body.error.field, 'careerLevel');
    const skill = await call('POST', '/api/talent-skills', { talentId: talent.id, activityId: activity.id, currentLevel: 1, careerLevel: 'L4' });
    assert.equal(skill.status, 201);

    // A level removed from the catalog later does not block editing other fields of the skill.
    assert.equal((await call('PATCH', `/api/activity-catalog/${activity.id}`, { l4: '' })).status, 200);
    assert.equal((await call('PATCH', `/api/talent-skills/${skill.body.record.id}`, { comment: 'Sigue' })).status, 200);
    assert.equal((await call('PATCH', `/api/talent-skills/${skill.body.record.id}`, { careerLevel: 'L1' })).body.error.field, 'careerLevel');

    const links = await call('GET', `/api/activity-catalog/${activity.id}/links`);
    assert.deepEqual(links.body.links.map((link) => link.text), ['1 competencia de talento']);
    const blocked = await call('DELETE', `/api/activity-catalog/${activity.id}`);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.message, links.body.message);

    assert.equal((await call('DELETE', `/api/talent-skills/${skill.body.record.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/activity-catalog/${activity.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/talents/${talent.id}`)).status, 200);
  });

  test('assignments keep optional start and end dates in order', async () => {
    const talent = (await call('POST', '/api/talents', { name: 'Talento Fechas' })).body.record;
    const reversed = await call('POST', '/api/assignments', { talentId: talent.id, percentage: 20, startDate: '2026-05-01', endDate: '2026-04-30' });
    assert.equal(reversed.status, 400);
    assert.equal(reversed.body.error.field, 'endDate');
    const created = await call('POST', '/api/assignments', { talentId: talent.id, percentage: 20, startDate: '2026-04-01', endDate: '2026-04-30' });
    assert.equal(created.status, 201);
    assert.equal(created.body.record.endDate, '2026-04-30');
    assert.equal((await call('PATCH', `/api/assignments/${created.body.record.id}`, { startDate: '2026-05-15' })).body.error.field, 'endDate');
    assert.equal((await call('PATCH', `/api/assignments/${created.body.record.id}`, { endDate: '' })).body.record.endDate, '');
    assert.equal((await call('DELETE', `/api/assignments/${created.body.record.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/talents/${talent.id}`)).status, 200);
  });

  test('assignments and certifications persist a reversible completion date without changing status', async () => {
    const talent = (await call('POST', '/api/talents', { name: 'Talento Finalización' })).body.record;
    const course = (await call('POST', '/api/training-catalog', { name: 'Cert Finalización' })).body.record;
    const assignment = (await call('POST', '/api/assignments', { talentId: talent.id, percentage: 30, endDate: '2026-11-30' })).body.record;
    assert.equal(assignment.completedDate, '');
    const finished = await call('PATCH', `/api/assignments/${assignment.id}`, { completedDate: '2026-11-20' });
    assert.equal(finished.status, 200);
    assert.equal(finished.body.record.completedDate, '2026-11-20');
    assert.equal(finished.body.record.endDate, '2026-11-30', 'a partial PATCH keeps the other fields');
    const reopened = await call('PATCH', `/api/assignments/${assignment.id}`, { completedDate: '' });
    assert.equal(reopened.body.record.completedDate, '');
    const badDate = await call('PATCH', `/api/assignments/${assignment.id}`, { completedDate: '2026-02-30' });
    assert.equal(badDate.status, 400);
    assert.equal(badDate.body.error.field, 'completedDate');

    const certification = (await call('POST', '/api/talent-certifications', { talentId: talent.id, courseId: course.id, renewalDate: '2026-12-31' })).body.record;
    assert.equal(certification.completedDate, '');
    const certified = await call('PATCH', `/api/talent-certifications/${certification.id}`, { completedDate: '2026-11-20' });
    assert.equal(certified.status, 200);
    assert.equal(certified.body.record.completedDate, '2026-11-20');
    assert.equal(certified.body.record.renewalDate, '2026-12-31');
    assert.equal(certified.body.record.status, certification.status, 'completion is independent of the certification status');
    const certBadDate = await call('PATCH', `/api/talent-certifications/${certification.id}`, { completedDate: '31/12/2026' });
    assert.equal(certBadDate.status, 400);
    assert.equal(certBadDate.body.error.field, 'completedDate');
    const certReopened = await call('PATCH', `/api/talent-certifications/${certification.id}`, { completedDate: '' });
    assert.equal(certReopened.body.record.completedDate, '');

    assert.equal((await call('DELETE', `/api/assignments/${assignment.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/talent-certifications/${certification.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/training-catalog/${course.id}`)).status, 200);
    assert.equal((await call('DELETE', `/api/talents/${talent.id}`)).status, 200);
  });

  test('performance reviews create several objectives at once and block deleting the talent', async () => {
    const talent = (await call('POST', '/api/talents', { name: 'Talento Review' })).body.record;
    const empty = await call('POST', '/api/performance-reviews', { talentId: talent.id, year: 2026, objectives: [] });
    assert.equal(empty.body.error.field, 'objectives');
    const badItem = await call('POST', '/api/performance-reviews', { talentId: talent.id, year: 2026, objectives: [{ objective: 'Uno' }, { objective: ' ' }] });
    assert.equal(badItem.status, 400);
    assert.match(badItem.body.error.message, /^Objetivo 2:/);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS count FROM performance_reviews').get().count, 0);
    const badUrl = await call('POST', '/api/performance-reviews', { talentId: talent.id, year: 2026, objective: 'Con enlace', linkUrl: 'javascript:alert(1)' });
    assert.equal(badUrl.body.error.field, 'linkUrl');

    const created = await call('POST', '/api/performance-reviews', {
      talentId: talent.id, year: '2026', objectives: [{ objective: 'Certificarse', linkTitle: 'Plan', linkUrl: 'https://example.com/plan' }, { objective: 'Mentorizar', notes: 'Q3' }],
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.records.length, 2);
    assert.deepEqual(created.body.records.map((row) => row.status), ['Pendiente', 'Pendiente']);
    assert.equal(created.body.records[0].talentName, 'Talento Review');
    assert.equal(created.body.records[0].year, 2026);

    const today = new Date().toISOString().slice(0, 10);
    const done = await call('PATCH', `/api/performance-reviews/${created.body.records[0].id}`, { status: 'Cumplido', resultDate: '1999-01-01' });
    assert.equal(done.body.record.status, 'Cumplido');
    assert.equal(done.body.record.resultDate, today);
    assert.equal((await call('PATCH', `/api/performance-reviews/${created.body.records[0].id}`, { status: 'Quizá' })).body.error.field, 'status');

    const objectiveId = created.body.records[0].id;
    const failed = await call('PATCH', `/api/performance-reviews/${objectiveId}`, {
      status: 'No cumplido', resultComment: '  Sin certificación  ', resultDate: '1999-01-01',
    });
    assert.equal(failed.status, 200);
    assert.equal(failed.body.record.status, 'No cumplido');
    assert.equal(failed.body.record.resultComment, 'Sin certificación');
    assert.equal(failed.body.record.resultDate, today);
    const kept = await call('PATCH', `/api/performance-reviews/${objectiveId}`, { resultComment: 'Motivo ampliado', resultDate: '1999-01-01' });
    assert.equal(kept.body.record.resultComment, 'Motivo ampliado');
    assert.equal(kept.body.record.resultDate, today);
    const cleared = await call('PATCH', `/api/performance-reviews/${objectiveId}`, { status: 'Cumplido' });
    assert.equal(cleared.body.record.resultDate, today);
    assert.equal((await call('PATCH', `/api/performance-reviews/${objectiveId}`, { resultComment: 'x'.repeat(2001) })).body.error.field, 'resultComment');

    await call('POST', '/api/assignments', { talentId: talent.id, percentage: 10 });
    const links = await call('GET', `/api/talents/${talent.id}/links`);
    assert.equal(links.status, 200);
    assert.equal(links.body.blocked, true);
    assert.deepEqual(links.body.links.map((link) => link.text), ['1 asignación', '2 objetivos de evaluación de desempeño']);
    const blocked = await call('DELETE', `/api/talents/${talent.id}`);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.message, 'No se puede eliminar el talento «Talento Review»: tiene vínculos con 1 asignación y 2 objetivos de evaluación de desempeño.');
    assert.equal((await call('GET', '/api/talents/nope/links')).status, 404);

    const batchFailed = await call('POST', '/api/performance-reviews', {
      talentId: talent.id, year: 2026,
      objectives: [{ objective: 'Fuera de plazo', status: 'No cumplido', resultComment: 'Sin disponibilidad', resultDate: '1999-01-01' }],
    });
    assert.equal(batchFailed.status, 201);
    assert.equal(batchFailed.body.records[0].resultComment, 'Sin disponibilidad');
    assert.equal(batchFailed.body.records[0].resultDate, today);

    const objectiveId2 = batchFailed.body.records[0].id;
    const reviewAction = await call('POST', `/api/performance-reviews/${objectiveId2}/actions`, { text: 'Revisar evidencia', dueDate: '2026-12-01' });
    assert.equal(reviewAction.status, 201);
    assert.equal(reviewAction.body.nextActionDate, '2026-12-01');
    await call('POST', `/api/performance-reviews/${objectiveId2}/actions`, { text: 'Nota de seguimiento', kind: 'note' });
    assert.equal((await call('DELETE', `/api/performance-reviews/${objectiveId2}`)).status, 200);
    assert.equal(app.db.prepare("SELECT COUNT(*) AS count FROM record_actions WHERE entity_type = 'performance_review' AND entity_id = ?").get(objectiveId2).count, 0);
  });
});
