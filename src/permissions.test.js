import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NAV_GROUPS, PEOPLE_TABS, REPORT_TABS } from './navigation.js';
import {
  PAGE_MODULES,
  PEOPLE_TAB_MODULES,
  PERMISSION_MODULES,
  REPORT_TAB_MODULES,
  USERS_MODULE,
  canViewPage,
  countGranted,
  filterNavGroups,
  filterTabsByModule,
  fullPermissions,
  grantsAll,
  hasAnyPermission,
  hasPermission,
  memberPermissions,
  moduleForRecordType,
  noPermissions,
  normalizePermissions,
  togglePermission,
} from './permissions.js';

test('normalizePermissions keeps declared actions only and makes edit/delete/export imply view', () => {
  const normalized = normalizePermissions({
    opportunities: { edit: true },
    training: { export: true, view: false },
    calendar: { edit: true, view: false },
    reports: { delete: true },
    unknown: { view: true },
  });
  assert.deepEqual(normalized.opportunities, { view: true, edit: true, delete: false, export: false });
  assert.deepEqual(normalized.training, { view: true, edit: false, delete: false, export: true });
  // Calendario only declares "Ver", so a stray edit grants nothing.
  assert.deepEqual(normalized.calendar, { view: false });
  assert.deepEqual(normalized.reports, { view: false, export: false });
  assert.equal(Object.hasOwn(normalized, 'unknown'), false);
  assert.deepEqual(Object.keys(normalized), PERMISSION_MODULES.map((module) => module.id));
  assert.deepEqual(normalizePermissions(null), noPermissions());
  assert.deepEqual(normalizePermissions('garbage'), noPermissions());
});

test('Miembro follows the documented read-only baseline; Administrador has all permissions', () => {
  const member = memberPermissions();
  const full = fullPermissions();
  for (const module of PERMISSION_MODULES) {
    for (const action of module.actions) {
      assert.equal(hasPermission(full, module.id, action), true);
      const expected = module.id !== USERS_MODULE && (action === 'view' || (module.id === 'training' && action === 'edit'));
      assert.equal(hasPermission(member, module.id, action), expected, `${module.id}.${action}`);
    }
  }
  assert.equal(grantsAll(full, member), true);
  assert.equal(grantsAll(member, full), false);
  assert.equal(countGranted(full) - countGranted(member), 27);
});

test('hasPermission rejects undeclared actions and missing permissions', () => {
  assert.equal(hasPermission(fullPermissions(), 'calendar', 'edit'), false);
  assert.equal(hasPermission(null, 'opportunities', 'view'), false);
  assert.equal(hasAnyPermission(normalizePermissions({ training: { view: true } }), ['people', 'training']), true);
  assert.equal(hasAnyPermission(noPermissions(), ['people', 'training']), false);
});

test('togglePermission checks Ver with any other action and clears the row when Ver is unchecked', () => {
  let permissions = togglePermission(noPermissions(), 'people', 'delete', true);
  assert.deepEqual(permissions.people, { view: true, edit: false, delete: true, export: false });
  permissions = togglePermission(permissions, 'people', 'edit', true);
  permissions = togglePermission(permissions, 'people', 'view', false);
  assert.deepEqual(permissions.people, { view: false, edit: false, delete: false, export: false });
  assert.deepEqual(togglePermission(permissions, 'calendar', 'edit', true).calendar, { view: false });
});

test('every sidebar page is gated by a known module, and Inicio is always visible', () => {
  const moduleIds = new Set(PERMISSION_MODULES.map((module) => module.id));
  for (const item of NAV_GROUPS.flatMap((group) => group.items)) {
    assert.ok(Object.hasOwn(PAGE_MODULES, item.id), `${item.id} has no permission mapping`);
    for (const moduleId of PAGE_MODULES[item.id] || []) assert.ok(moduleIds.has(moduleId), moduleId);
  }
  assert.equal(canViewPage(noPermissions(), 'home'), true);
  assert.equal(canViewPage(noPermissions(), 'pipeline'), false);
  assert.equal(canViewPage(normalizePermissions({ resources: { view: true } }), 'resource-quality-gates'), true);
  assert.equal(canViewPage(normalizePermissions({ performance: { view: true } }), 'talents'), true);
});

test('filterNavGroups hides pages without view and drops empty groups', () => {
  const permissions = normalizePermissions({ opportunities: { view: true }, settings: { view: true } });
  const groups = filterNavGroups(NAV_GROUPS, permissions);
  const ids = groups.flatMap((group) => group.items.map((item) => item.id));
  assert.deepEqual(ids, ['home', 'pipeline', 'settings']);
  assert.equal(groups.some((group) => group.id === 'masterData'), false);
  const adminIds = filterNavGroups(NAV_GROUPS, fullPermissions()).flatMap((group) => group.items.map((item) => item.id));
  assert.deepEqual(adminIds, NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id)));
});

test('"Usuarios y perfiles" sits right before "Configuración" at the bottom of the menu', () => {
  const ids = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.id));
  assert.deepEqual(ids.slice(-2), ['users', 'settings']);
  const memberIds = filterNavGroups(NAV_GROUPS, memberPermissions()).flatMap((group) => group.items.map((item) => item.id));
  assert.equal(memberIds.includes('users'), false);
  assert.equal(memberIds.at(-1), 'settings');
});

test('People and report tabs follow their module permissions', () => {
  const trainingOnly = normalizePermissions({ training: { view: true }, reports: { view: true } });
  assert.deepEqual(filterTabsByModule(PEOPLE_TABS, trainingOnly, PEOPLE_TAB_MODULES).map((tab) => tab.id), ['training']);
  for (const tab of PEOPLE_TABS) assert.ok(Object.hasOwn(PEOPLE_TAB_MODULES, tab.id), tab.id);
  for (const tab of REPORT_TABS) assert.ok(Object.hasOwn(REPORT_TAB_MODULES, tab.id), tab.id);
  assert.deepEqual(filterTabsByModule(REPORT_TABS, trainingOnly, REPORT_TAB_MODULES).map((tab) => tab.id), ['summary', 'monthly', 'monthlyReport', 'training']);
});

test('record types map to their permission module', () => {
  assert.equal(moduleForRecordType('opportunity'), 'opportunities');
  assert.equal(moduleForRecordType('delivery-projects'), 'projects');
  assert.equal(moduleForRecordType('performance_review'), 'performance');
  assert.equal(moduleForRecordType('client'), null);
});
