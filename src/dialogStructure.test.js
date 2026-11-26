import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('delete dialog body is padded around the resize handle', () => {
  const css = read('./styles.css');
  const rule = css.match(/\.delete-dialog \.dialog-body\s*\{([^}]*)\}/);
  assert.ok(rule, 'the delete dialog body has its own padding rule');
  assert.match(rule[1], /padding:\s*24px 12px 24px 24px/);
  assert.match(css, /\.resizable-dialog > form, \.resizable-dialog > \.dialog-body\s*\{[^}]*margin-right:\s*12px/);
});

test('record panels keep a details action when row clicks open the edit dialog', () => {
  const ui = read('./OperationsUi.jsx');
  assert.match(ui, /onDetails/);
  assert.match(ui, /onClick=\{\(\) => onDetails\(row\)\}>Detalles<\/button>/);
});
