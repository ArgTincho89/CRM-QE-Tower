import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ApiError, deleteServiceYear, replaceBuiltinResourceDocument, unlinkInitiativeOpportunity, updateBuiltinResource } from './api.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function respond(status, payload) {
  const calls = [];
  globalThis.fetch = async (...args) => {
    calls.push(args);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => JSON.stringify(payload),
    };
  };
  return calls;
}

test('deleteServiceYear sends a DELETE to the encoded fiscal-year URL', async () => {
  const calls = respond(200, { ok: true });
  await deleteServiceYear(2030);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/service-years/2030');
  assert.deepEqual(calls[0][1], { method: 'DELETE', credentials: 'same-origin', headers: {} });
});

test('deleteServiceYear surfaces the server conflict message', async () => {
  respond(409, { error: { code: 'year_has_services', message: 'No se puede eliminar el ejercicio 2026: tiene 2 servicios. Elimínalos antes.' } });
  await assert.rejects(deleteServiceYear(2026), (error) =>
    error instanceof ApiError && error.status === 409 && error.message.includes('tiene 2 servicios'));
});

test('unlinkInitiativeOpportunity sends DELETE to the encoded relationship URL', async () => {
  const calls = respond(200, { initiative: { id: 'IN/1' }, opportunity: { id: 'OP 1' } });
  await unlinkInitiativeOpportunity('IN/1', 'OP 1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/initiatives/IN%2F1/opportunities/OP%201');
  assert.deepEqual(calls[0][1], { method: 'DELETE', credentials: 'same-origin', headers: {} });
});

test('built-in title edits normalize valid titles and reject invalid titles before sending a request', async () => {
  const calls = respond(200, { resource: { id: 'resource-quality-gates', title: 'Café guide' } });
  await updateBuiltinResource('resource-quality-gates', { title: '  Cafe\u0301 guide  ' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/resources/builtins/resource-quality-gates');
  assert.equal(calls[0][1].body, JSON.stringify({ title: 'Café guide' }));

  const invalidCalls = respond(200, { ok: true });
  for (const title of [undefined, '   ', 'undefined', '\tInvalid', 'x'.repeat(201)]) {
    assert.throws(() => updateBuiltinResource('resource-quality-gates', { title }), (error) =>
      error instanceof ApiError && error.status === 400 && error.field === 'displayTitle');
  }
  assert.equal(invalidCalls.length, 0);
});

test('built-in document replacement sends the normalized title with the content in one request', async () => {
  const calls = respond(200, { resource: { id: 'resource-normativa-calidad' } });
  const file = { name: 'replacement.html' };
  await replaceBuiltinResourceDocument('resource-normativa-calidad', file, '  Cafe\u0301 guide  ');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/resources/builtins/resource-normativa-calidad/content');
  assert.equal(calls[0][1].method, 'PUT');
  assert.equal(calls[0][1].body, file);
  assert.equal(calls[0][1].headers['x-resource-title'], encodeURIComponent('Café guide'));
});
