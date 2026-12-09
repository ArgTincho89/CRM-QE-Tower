import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DIALOG_WIDTH_PREFIX, DIALOG_WIDTH_STEP, MAX_DIALOG_WIDTH, MIN_DIALOG_WIDTH, clampDialogWidth, dialogWidthKey, loadDialogWidth, removeDialogWidth, saveDialogWidth } from './dialogSize.js';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

const failingStorage = {
  getItem() { throw new Error('blocked'); },
  setItem() { throw new Error('quota'); },
  removeItem() { throw new Error('blocked'); },
};

describe('dialog width storage keys', () => {
  test('sanitize kinds and fall back to default', () => {
    assert.equal(dialogWidthKey('opportunity'), `${DIALOG_WIDTH_PREFIX}opportunity`);
    assert.equal(dialogWidthKey('Service Year'), `${DIALOG_WIDTH_PREFIX}service-year`);
    assert.equal(dialogWidthKey('Bad Kind!!'), `${DIALOG_WIDTH_PREFIX}bad-kind`);
    assert.equal(dialogWidthKey(null), `${DIALOG_WIDTH_PREFIX}default`);
    assert.equal(dialogWidthKey(''), `${DIALOG_WIDTH_PREFIX}default`);
  });
});

describe('dialog width clamping', () => {
  test('honors minimum, maximum and custom bounds', () => {
    assert.equal(clampDialogWidth(100), MIN_DIALOG_WIDTH);
    assert.equal(clampDialogWidth(2000), MAX_DIALOG_WIDTH);
    assert.equal(clampDialogWidth('640'), 640);
    assert.equal(clampDialogWidth(350, { min: 400, max: 600, viewportWidth: 700 }), 400);
    assert.equal(clampDialogWidth(700, { min: 400, max: 600, viewportWidth: 700 }), 600);
  });

  test('bounds the dialog to the viewport even below its preferred minimum', () => {
    assert.equal(clampDialogWidth(640, { viewportWidth: 500 }), 476);
    assert.equal(clampDialogWidth(640, { viewportWidth: 300 }), 276);
    assert.equal(clampDialogWidth(640, { viewportWidth: 320 }), 296);
    assert.equal(clampDialogWidth(280, { viewportWidth: 320 }), 280);
  });

  test('returns null for invalid values', () => {
    for (const value of [null, undefined, NaN, Infinity, '', '   ', 'abc', '12px', true, {}]) {
      assert.equal(clampDialogWidth(value), null);
    }
  });
});

describe('dialog width preferences', () => {
  test('load ignores missing and non-numeric values', () => {
    assert.equal(loadDialogWidth('details', { storage: memoryStorage() }), null);
    assert.equal(loadDialogWidth('details', { storage: memoryStorage({ [dialogWidthKey('details')]: 'wide' }) }), null);
    assert.equal(loadDialogWidth('details', { storage: failingStorage }), null);
    assert.equal(loadDialogWidth('details', { storage: null }), null);
  });

  test('save writes the clamped integer and reports success', () => {
    const storage = memoryStorage();
    assert.equal(saveDialogWidth('initiative', 9999, { storage, viewportWidth: 1000 }), true);
    assert.equal(storage.data.get(dialogWidthKey('initiative')), '976');
    assert.equal(loadDialogWidth('initiative', { storage, viewportWidth: 1000 }), 976);
    assert.equal(saveDialogWidth('details', 'abc', { storage }), false);
    assert.equal(storage.data.has(dialogWidthKey('details')), false);
  });

  test('storage errors are reported without throwing', () => {
    assert.equal(saveDialogWidth('details', 640, { storage: failingStorage }), false);
    assert.equal(removeDialogWidth('details', { storage: failingStorage }), false);
  });

  test('remove deletes the saved value', () => {
    const storage = memoryStorage({ [dialogWidthKey('details')]: '640' });
    assert.equal(removeDialogWidth('details', { storage }), true);
    assert.equal(storage.data.has(dialogWidthKey('details')), false);
    assert.equal(removeDialogWidth('details', { storage: null }), false);
  });

  test('keyboard step is 24 pixels', () => {
    assert.equal(DIALOG_WIDTH_STEP, 24);
  });
});
