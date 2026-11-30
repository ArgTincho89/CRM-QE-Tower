import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ApiError, deleteServiceYear, unlinkInitiativeOpportunity } from './api.js';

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
