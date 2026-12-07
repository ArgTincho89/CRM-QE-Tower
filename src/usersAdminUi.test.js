import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PASSWORD_MIN_LENGTH, validateNewPassword, validatePasswordChange } from './passwordPolicy.js';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('new password validation mirrors the server policy', () => {
  assert.equal(validateNewPassword(''), 'Este campo es obligatorio');
  assert.match(validateNewPassword('x'.repeat(PASSWORD_MIN_LENGTH - 1)), /al menos 8 caracteres/);
  assert.equal(validateNewPassword('x'.repeat(PASSWORD_MIN_LENGTH)), '');
  assert.match(validateNewPassword('x'.repeat(201)), /no puede superar/);
});

test('own password change requires the current password, a different new one and a matching confirmation', () => {
  assert.deepEqual(Object.keys(validatePasswordChange({ currentPassword: '', newPassword: '', confirmPassword: '' })).sort(), ['confirmPassword', 'currentPassword', 'newPassword']);
  assert.match(validatePasswordChange({ currentPassword: 'same-password', newPassword: 'same-password', confirmPassword: 'same-password' }).newPassword, /distinta/);
  assert.match(validatePasswordChange({ currentPassword: 'old-password', newPassword: 'new-password', confirmPassword: 'other-password' }).confirmPassword, /no coinciden/);
  assert.deepEqual(validatePasswordChange({ currentPassword: 'old-password', newPassword: 'new-password', confirmPassword: 'new-password' }), {});
});

test('the app shell applies profile permissions to menu, pages and the forced password change', () => {
  const app = read('./App.jsx');
  assert.match(app, /<PermissionsProvider permissions=\{permissions\} scopes=\{user\.scopes\} limited=\{user\.limited\}>/);
  assert.match(app, /filterNavGroups\(NAV_GROUPS, permissions\)/);
  assert.match(app, /!pageAllowed \? <UnauthorizedPage/);
  assert.match(app, /<h2>Acceso no autorizado<\/h2>/);
  assert.match(app, /if \(user\.mustChangePassword\) \{\s*return <ForcedPasswordChange/);
  assert.match(app, /page === 'users'\s*\? <UsersAdminPage/);
  // Configuración no longer claims that every user has the same permissions.
  assert.doesNotMatch(app, /tienen los mismos permisos/);
  assert.match(app, /onClick=\{onChangePassword\}>Cambiar contraseña<\/button>/);
});

test('record dialogs open read-only without "Crear/Editar"', () => {
  const app = read('./App.jsx');
  assert.equal((app.match(/<fieldset className="dialog-fieldset" disabled=\{readOnly\}>/g) || []).length, 4);
  assert.equal((app.match(/\{readOnly \? 'Cerrar' : 'Cancelar'\}/g) || []).length, 4);
  assert.match(read('./OperationsUi.jsx'), /Solo lectura: tu perfil no permite modificar este registro\./);
  const css = read('./styles.css');
  assert.match(css, /\.dialog-fieldset\s*\{[^}]*border:\s*0/);
});

test('"Usuarios y perfiles" reuses the shared table actions and protects the Administrador profile', () => {
  const page = read('./UsersAdminPage.jsx');
  assert.match(page, /className: 'master-actions'/);
  assert.match(page, /readOnly=\{!canEdit \|\| Boolean\(editingProfile\.locked\)\}/);
  assert.match(page, /disabled=\{readOnly \|\| profile\.locked\}/);
  assert.match(page, /isModuleAction\(module\.id, action\)/);
  assert.match(page, /togglePermission\(/);
  assert.match(page, /can\('users', 'export'\)/);
  assert.match(page, /anonymizeAdminUser\(user\.id\)/);
  assert.match(page, /window\.confirm\(`¿Anonimizar definitivamente/);
  assert.doesNotMatch(page, /<button[^>]*disabled[^>]*>Anonimizar/);
  for (const label of ['+ Dar de alta un usuario', '+ Nuevo perfil', 'Restablecer contraseña', 'Último acceso', 'Exportar datos', 'Limitar', 'Anonimizar', 'Perfiles y permisos']) assert.ok(page.includes(label), label);
  assert.match(page, /scopeOptions\.talents\.map/);
  assert.match(page, /permission-comparison-matrix/);
});

test('Talent rows expose the authorized inline anonymization action with explicit destructive confirmation', () => {
  const people = read('./PeoplePage.jsx');
  const operations = read('./OperationsUi.jsx');
  assert.match(people, /isAdministrator && can\('users', 'delete'\)/);
  assert.match(people, /anonymizeAdminTalent\(row\.id\)/);
  assert.match(people, /window\.confirm\(`¿Anonimizar definitivamente a \$\{row\.name\}/);
  assert.match(people, /onAnonymize=\{anonymize\}/);
  assert.match(operations, /aria-label=\{`Anonimizar \$\{row\.name \|\| row\.id\}`\}/);
  assert.doesNotMatch(operations, /disabled[^>]*Anonimizar/);
});
