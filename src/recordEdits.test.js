import assert from 'node:assert/strict';
import test from 'node:test';
import { getActionEditPayload, getCommentEditBody, getMilestoneEditPayload, updateIfChanged } from './recordEdits.js';

test('action edits normalize text and optional fields before deciding whether to update', () => {
  const current = { id: 'a1', kind: 'action', text: 'Call client', dueDate: '', status: 'pending', milestoneId: '' };
  const submitted = { ...current, text: '  Call client  ', dueDate: null, milestoneId: null };
  assert.equal(getActionEditPayload(current, submitted, true), null);
  assert.deepEqual(getActionEditPayload(current, { ...submitted, dueDate: '2026-12-01' }, true), {
    text: 'Call client', dueDate: '2026-12-01', status: 'pending', milestoneId: '',
  });
});

test('note edits compare only their normalized text', () => {
  const current = { id: 'n1', kind: 'note', text: 'Review plan' };
  assert.equal(getActionEditPayload(current, { ...current, text: ' Review plan ' }, false), null);
  assert.deepEqual(getActionEditPayload(current, { ...current, text: 'Review revised plan' }, false), { text: 'Review revised plan' });
});

test('milestone edits normalize title and date before deciding whether to update', () => {
  const current = { id: 'm1', title: 'Kickoff', dueDate: '' };
  assert.equal(getMilestoneEditPayload(current, { ...current, title: ' Kickoff ', dueDate: null }), null);
  assert.deepEqual(getMilestoneEditPayload(current, { ...current, dueDate: '2026-12-01' }), { title: 'Kickoff', dueDate: '2026-12-01' });
});

test('comment edits trim surrounding whitespace before deciding whether to update', () => {
  assert.equal(getCommentEditBody('Existing comment', ' Existing comment  '), null);
  assert.equal(getCommentEditBody('Existing comment', 'Updated comment'), 'Updated comment');
});

test('unchanged action, milestone, and comment edits do not invoke the update callback', async () => {
  const update = () => { throw new Error('An unchanged edit must not call the API'); };
  const cases = [
    [{ kind: 'action', text: 'Call client', dueDate: '', status: 'pending' }, { kind: 'action', text: ' Call client ', dueDate: null, status: 'pending' }, (current, submitted) => getActionEditPayload(current, submitted, false)],
    [{ title: 'Kickoff', dueDate: '' }, { title: ' Kickoff ', dueDate: null }, getMilestoneEditPayload],
    ['Existing comment', ' Existing comment ', getCommentEditBody],
  ];

  for (const [current, submitted, createPayload] of cases) {
    assert.deepEqual(await updateIfChanged(current, submitted, createPayload, update), { changed: false });
  }
});
