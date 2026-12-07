import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PEOPLE_TABS, REPORT_TABS, TRAINING_TABS, TEAM_ABSENCE_URL, TEAM_ABSENCE_USERSCRIPT_PATH, VACATIONS_URL, DEFAULT_MASTER_DATA_TAB, MASTER_DATA_TABS, NAV_GROUPS, NAV_ITEMS, PAGE_ITEMS, PAGE_REDIRECTS, RESOURCE_LINKS, RESOURCE_PAGES, buildPipelineNavigationFilters, isMasterDataTab, isPeopleTab, resolveNavigationTarget } from './navigation.js';
import { createDefaultAdvancedFilters } from './pipelineFilters.js';

describe('sidebar navigation', () => {
  const operations = NAV_GROUPS.find((group) => group.id === 'operations');
  const masterData = NAV_GROUPS.find((group) => group.id === 'masterData');

  test('operational sections keep home, initiatives and pipeline first and place Proyectos after Acuerdos Marco', () => {
    assert.deepEqual(operations.items.slice(0, 6).map((item) => item.id), ['home', 'initiatives', 'pipeline', 'crossSelling', 'agreements', 'projects']);
    assert.equal(operations.items.at(-1).id, 'analytics');
    assert.equal(operations.items.some((item) => item.id === 'proposals'), false);
  });

  test('the pipeline entry is labelled "Oportunidades", Cross-selling keeps its stable id, and the account page closes the menu', () => {
    assert.equal(operations.items.find((item) => item.id === 'pipeline').label, 'Oportunidades');
    assert.equal(operations.items.find((item) => item.id === 'crossSelling').label, 'Cross-selling');
    const account = NAV_GROUPS.at(-1);
    assert.equal(account.id, 'account');
    assert.equal(account.label, 'Configuración');
    assert.deepEqual(account.items.map((item) => [item.id, item.label]), [['users', 'Usuarios y perfiles'], ['settings', 'Cuenta y sesión']]);
  });

  test('master data is a single "Datos Maestros" entry after the operational sections', () => {
    assert.deepEqual(masterData.items.map((item) => [item.id, item.label]), [['masterData', 'Datos Maestros']]);
    assert.ok(NAV_GROUPS.indexOf(masterData) > NAV_GROUPS.indexOf(operations));
  });

  test('every page id is reachable exactly once, from the menu or the Recursos list', () => {
    const menuIds = NAV_ITEMS.map((item) => item.id);
    const expectedPages = ['home', 'pipeline', 'initiatives', 'proposals', 'agreements', 'calendar', 'crossSelling', 'analytics', 'settings', 'users', 'masterData', 'talents', 'projects', 'resources', 'resource-quality-gates', 'resource-normativa-calidad', 'resource-agentic-quality-engineering'];
    assert.equal(new Set(menuIds).size, menuIds.length);
    const pageIds = PAGE_ITEMS.map((item) => item.id);
    assert.equal(new Set(pageIds).size, pageIds.length);
    assert.deepEqual(pageIds.sort(), [...expectedPages].sort());
  });

  test('the former master data pages are tabs of Datos Maestros, Servicios included', () => {
    assert.deepEqual(MASTER_DATA_TABS.map((tab) => [tab.id, tab.label]), [['clients', 'Clientes'], ['lobs', 'LoB'], ['towers', 'Towers'], ['people', 'Responsables'], ['services', 'Servicios']]);
    assert.equal(DEFAULT_MASTER_DATA_TAB, 'clients');
    for (const tab of MASTER_DATA_TABS) assert.equal(NAV_ITEMS.some((item) => item.id === tab.id), false);
    assert.equal(isMasterDataTab('people'), true);
    assert.equal(isMasterDataTab('pipeline'), false);
    assert.equal(isMasterDataTab(null), false);
  });

  test('the retired Oportunidades page and hidden Propuestas route are absent from the menu', () => {
    assert.equal(NAV_ITEMS.some((item) => item.id === 'opportunities'), false);
    assert.equal(NAV_ITEMS.some((item) => item.id === 'proposals'), false);
    assert.ok(PAGE_ITEMS.some((item) => item.id === 'proposals'));
  });
});

describe('resources group', () => {
  const resources = NAV_GROUPS.find((group) => group.id === 'resources');

  test('Recursos is a single menu entry just after Datos Maestros, before Configuración', () => {
    assert.equal(NAV_GROUPS.at(-2), resources);
    assert.equal(NAV_GROUPS.at(-3).id, 'masterData');
    assert.deepEqual(resources.items.map((item) => [item.id, item.label, item.icon]), [['resources', 'Recursos', 'book']]);
  });

  test('the Recursos page lists every resource link in display order', () => {
    assert.deepEqual(RESOURCE_LINKS.map((item) => item.label), [
      'SharePoint QA Sol&Tech',
      'QA-Aceleradores-Demos',
      'Normativa de calidad',
      'Modelo de gobernanza de Quality Gates',
      'Agentic Quality Engineering',
    ]);
  });

  test('the external Recursos entries are links, not pages', () => {
    const external = RESOURCE_LINKS.filter((item) => item.href);
    assert.deepEqual(external.map((item) => item.label), ['SharePoint QA Sol&Tech', 'QA-Aceleradores-Demos']);
    assert.equal(external[0].href, 'https://seidor.sharepoint.com/teams/QASolTech/SitePages/Home.aspx');
    assert.equal(external[1].href, 'https://seidor-my.sharepoint.com/:f:/r/personal/jgonzalez24_seidor_es/_layouts/15/onedrive.aspx?id=%2Fpersonal%2Fjgonzalez24%5Fseidor%5Fes%2FDocuments%2F01%2E%20QA%20%2D%20Quality%20Assurance%20Drive%2F99%2E%20SEIDOR%2F00%2E%20QE%20Tower%20Core%2F03%2E%20Aceleradores%20%2D%20Demos%2F01%2E%20QA%2DAceleradores%2DDemos&share=cgpB9Mi1maZqRZbK6VUMHsPkEgUDWZYwmdcEWVCpSUcYiuKjDg');
    for (const item of external) {
      assert.equal(PAGE_ITEMS.includes(item), false);
      assert.deepEqual(resolveNavigationTarget(item.id), { page: 'pipeline', view: null });
    }
  });

  test('vacations use a token-free SuccessFactors URL and an opt-in marked userscript deep link', async () => {
    assert.equal(VACATIONS_URL, 'https://performancemanager.successfactors.eu/sf/timeoff');
    assert.equal(VACATIONS_URL.includes('_s.crb'), false);
    assert.equal(TEAM_ABSENCE_URL, `${VACATIONS_URL}?crmView=team-absence-direct-reports`);
    assert.equal(TEAM_ABSENCE_USERSCRIPT_PATH, '/sap-team-absence.user.js');
    const { readFile } = await import('node:fs/promises');
    const userscript = await readFile(new URL('../public/sap-team-absence.user.js', import.meta.url), 'utf8');
    assert.match(userscript, /window\.location\.origin !== 'https:\/\/performancemanager\.successfactors\.eu'/);
    assert.match(userscript, /window\.location\.pathname !== '\/sf\/timeoff'/);
    assert.match(userscript, /get\('crmView'\) !== MARKER/);
    assert.match(userscript, /CONTROL_TIMEOUT_MS = 20000/);
    assert.match(userscript, /idEssContainer---main--idShowTeamAbsenceCalendar/);
    assert.match(userscript, /idTAC---main--idButtonDirectReports-button/);
    assert.doesNotMatch(userscript, /fetch\(|XMLHttpRequest|document\.cookie/);
    assert.equal(RESOURCE_LINKS.some((item) => item.label === 'Lista de vacaciones'), false);
  });

  test('quality standards come before the quality gates governance model', () => {
    const documents = RESOURCE_LINKS.filter((item) => item.resource).map((item) => item.id);
    assert.deepEqual(documents, ['resource-normativa-calidad', 'resource-quality-gates', 'resource-agentic-quality-engineering']);
  });

  test('the internal documents open in-app pages backed by /resources/', () => {
    assert.deepEqual(Object.fromEntries(Object.entries(RESOURCE_PAGES).map(([id, item]) => [id, [item.label, item.resource]])), {
      'resource-quality-gates': ['Modelo de gobernanza de Quality Gates', '/resources/quality-gates.html'],
      'resource-normativa-calidad': ['Normativa de calidad', '/resources/normativa-calidad.html'],
      'resource-agentic-quality-engineering': ['Agentic Quality Engineering', '/resources/agentic-quality-engineering.html'],
    });
    for (const id of Object.keys(RESOURCE_PAGES)) assert.deepEqual(resolveNavigationTarget(id), { page: id, view: null });
  });
});

describe('navigation targets', () => {
  test('the retired opportunities page redirects to the CRM QE table view', () => {
    assert.deepEqual(resolveNavigationTarget('opportunities'), { page: 'pipeline', view: 'table' });
  });

  test('a redirect result is a copy, so callers cannot mutate the redirect map', () => {
    const target = resolveNavigationTarget('opportunities');
    target.view = 'kanban';
    assert.equal(PAGE_REDIRECTS.opportunities.view, 'table');
  });

  test('former master data page ids open Datos Maestros on the matching tab', () => {
    for (const tab of MASTER_DATA_TABS) {
      assert.deepEqual(resolveNavigationTarget(tab.id), { page: 'masterData', view: null, tab: tab.id });
    }
    assert.deepEqual(resolveNavigationTarget('clients', { outcome: 'won' }), { page: 'masterData', view: null, tab: 'clients', filters: null });
  });

  test('menu pages resolve to themselves without forcing a view', () => {
    assert.deepEqual(resolveNavigationTarget('masterData'), { page: 'masterData', view: null });
    assert.deepEqual(resolveNavigationTarget('pipeline'), { page: 'pipeline', view: null });
  });

  test('unknown page ids fall back to the pipeline', () => {
    assert.deepEqual(resolveNavigationTarget('missing'), { page: 'pipeline', view: null });
    assert.deepEqual(resolveNavigationTarget(undefined), { page: 'pipeline', view: null });
  });
});

describe('navigation with filters', () => {
  test('a filter payload opens the CRM QE table with those filters and defaults elsewhere', () => {
    const target = resolveNavigationTarget('pipeline', { outcome: 'won' });
    assert.equal(target.page, 'pipeline');
    assert.equal(target.view, 'table');
    assert.deepEqual(target.filters.toolbar, { stage: 'all', tower: 'all', owner: 'all' });
    assert.deepEqual(target.filters.advanced, { ...createDefaultAdvancedFilters(), outcome: 'won' });
  });

  test('toolbar keys go to the toolbar and advanced keys to the advanced filters', () => {
    const { filters } = resolveNavigationTarget('pipeline', { stage: 'proposal', opportunityType: 'tender', createdFrom: '2026-03-01', createdTo: '2026-03-31' });
    assert.equal(filters.toolbar.stage, 'proposal');
    assert.equal(filters.advanced.opportunityType, 'tender');
    assert.equal(filters.advanced.createdFrom, '2026-03-01');
    assert.equal(filters.advanced.createdTo, '2026-03-31');
  });

  test('report links filter by resolution date; the retired close-date keys are ignored', () => {
    const { filters } = resolveNavigationTarget('pipeline', { outcome: 'won', resolutionFrom: '2026-03-01', resolutionTo: '2026-03-31', closeFrom: '2026-01-01' });
    assert.deepEqual(filters.advanced, { ...createDefaultAdvancedFilters(), outcome: 'won', resolutionFrom: '2026-03-01', resolutionTo: '2026-03-31' });
  });

  test('unknown keys, empty strings and non-string values are ignored', () => {
    const filters = buildPipelineNavigationFilters({ bogus: 'x', outcome: '', towerId: 7 });
    assert.deepEqual(filters.advanced, createDefaultAdvancedFilters());
    assert.equal(filters.toolbar.stage, 'all');
    assert.equal(Object.hasOwn(filters.advanced, 'bogus'), false);
  });

  test('redirected pages keep their redirect view when filtered', () => {
    assert.equal(resolveNavigationTarget('opportunities', { outcome: 'lost' }).view, 'table');
  });

  test('non-pipeline pages resolve normally with no filters to apply', () => {
    assert.deepEqual(resolveNavigationTarget('initiatives', { outcome: 'won' }), { page: 'initiatives', view: null, filters: null });
  });

  test('without a payload the result shape is unchanged', () => {
    assert.equal(Object.hasOwn(resolveNavigationTarget('pipeline'), 'filters'), false);
  });

  test('the operational menu places Proyectos, Personas, Calendario and Informes in that order after Acuerdos Marco', () => {
    const ids = NAV_GROUPS.find((group) => group.id === 'operations').items.map((item) => item.id);
    assert.deepEqual(ids.slice(ids.indexOf('agreements') + 1, ids.indexOf('agreements') + 5), ['projects', 'talents', 'calendar', 'analytics']);
  });
});

describe('People and Proyectos pages', () => {
  const operations = NAV_GROUPS.find((group) => group.id === 'operations');

  test('Personas and Proyectos keep their labels after the menu reorder', () => {
    assert.equal(operations.items.find((item) => item.id === 'talents').label, 'Personas');
    assert.equal(operations.items.find((item) => item.id === 'projects').label, 'Proyectos');
  });

  test('the former "people" page id still opens the Responsables master data tab', () => {
    assert.deepEqual(resolveNavigationTarget('people'), { page: 'masterData', view: null, tab: 'people' });
    assert.deepEqual(resolveNavigationTarget('talents'), { page: 'talents', view: null });
  });

  test('People tabs and Formación sub-tabs keep their order', () => {
    assert.deepEqual(PEOPLE_TABS.map((tab) => tab.label), ['Personas', 'Competencias por talento', 'Catálogo de actividades por niveles', 'Asignaciones', 'Formación', 'Evaluación de desempeño', 'Vacaciones']);
    assert.equal(PEOPLE_TABS.at(-1).id, 'vacations');
    assert.equal(isPeopleTab('vacations'), true);
    assert.deepEqual(TRAINING_TABS.map((tab) => tab.label), ['Catálogo de formación', 'Plan de formación', 'Certificaciones por talento', 'Estrategia de formación']);
  });

  test('report tabs place Oportunidades after Iniciativas, Proyectos after Acuerdos Marco, and Servicios after Proyectos', () => {
    const ids = REPORT_TABS.map((tab) => tab.id);
    assert.equal(ids[ids.indexOf('initiatives') + 1], 'opportunities');
    assert.equal(ids[ids.indexOf('agreements') + 1], 'projects');
    assert.equal(ids[ids.indexOf('projects') + 1], 'services');
  });
});

test('Recursos splits internal documents from external links, keeping each group in display order', async () => {
  const { RESOURCE_SECTIONS } = await import('./navigation.js');
  assert.deepEqual(RESOURCE_SECTIONS.map((section) => section.title), ['Documentos internos', 'Enlaces externos']);
  const [documents, external] = RESOURCE_SECTIONS;
  assert.ok(documents.items.length > 0 && documents.items.every((item) => item.resource && !item.href));
  assert.ok(external.items.length > 0 && external.items.every((item) => item.href && !item.resource));
  assert.equal(documents.items.length + external.items.length, RESOURCE_LINKS.length);
});
