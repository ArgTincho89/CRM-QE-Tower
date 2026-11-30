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

test('table action buttons keep intrinsic sizing and wrap within scrollable tables', () => {
  const css = read('./styles.css');
  assert.match(css, /\.master-actions\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.master-actions \.button\s*\{[^}]*flex:\s*0 0 auto/);
  assert.match(css, /\.list-view, \.table-wrap\s*\{[^}]*overflow:\s*auto/);
});

test('initiative and agreement table action cells stay inline and content-sized inside the scroll wrapper', () => {
  const css = read('./styles.css');
  const app = read('./App.jsx');
  assert.match(app, /className="data-table initiative-table"/);
  assert.match(app, /className="data-table secondary-table agreements-table"/);
  assert.match(css, /\.initiative-table td\.master-actions, \.agreements-table td\.master-actions\s*\{[^}]*width:\s*max-content;[^}]*min-width:\s*max-content;[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*4px;[^}]*white-space:\s*nowrap/);
  assert.doesNotMatch(css, /\.initiative-table td\.master-actions\s*\{[^}]*width:\s*1%/);
  assert.match(css, /\.list-view, \.table-wrap\s*\{[^}]*overflow:\s*auto/);
});

test('record dialog multi-select normalizes both field-option shapes', () => {
  const ui = read('./OperationsUi.jsx');
  assert.match(ui, /options=\{normalizeMultiSelectOptions\(optionsOf\(field\)\)\}/);
});

test('initiative opportunities can be unlinked only after confirmation and stay in the initiative list until success', () => {
  const app = read('./App.jsx');
  const unlink = app.slice(app.indexOf('const unlinkOpportunity = async (item)'), app.indexOf('return <ResizableDialog kind="initiative"'));
  assert.match(unlink, /window\.confirm\([\s\S]*?La oportunidad se conservará con sus datos/);
  assert.match(unlink, /await onUnlinkOpportunity\(record, item\)/);
  assert.match(unlink, /catch \(err\) \{\s*setError\(err\?\.message/);
  assert.match(app, /onUnlinkOpportunity=\{unlinkOpportunityFromInitiative\}/);
  assert.match(app, /onUnlinkOpportunity && <button type="button" className="button button-secondary"[^>]*onClick=\{\(\) => unlinkOpportunity\(item\)\}/);
  assert.match(app, /unlinkingOpportunityId === item\.id \? 'Desvinculando…' : 'Desvincular'/);
});

test('record panels keep a details action when row clicks open the edit dialog', () => {
  const ui = read('./OperationsUi.jsx');
  assert.match(ui, /onDetails/);
  assert.match(ui, /onClick=\{\(\) => onDetails\(row\)\}>Detalles<\/button>/);
});

test('opportunity dates show the derived milestone date without a milestone-name field', () => {
  const app = read('./App.jsx');
  assert.doesNotMatch(app, /<label className="form-field">Próximo hito/);
  assert.match(app, /<label className="form-field">Fecha próximo hito<input type="date" value=\{milestoneDate\} readOnly/);
});

test('entering Oportunidades collapses advanced filters without forcing them open during history restoration', () => {
  const app = read('./App.jsx');
  assert.match(app, /if \(target\.page === 'pipeline'\) setAdvancedFiltersOpen\(false\)/);
  const applyEntry = app.slice(app.indexOf('const applyEntry ='), app.indexOf('// The popstate listener'));
  assert.doesNotMatch(applyEntry, /setAdvancedFiltersOpen\(true\)/);
});

test('the home welcome omits the obsolete eyebrow and explanatory subtitle', () => {
  const app = read('./App.jsx');
  const homeBranch = app.slice(app.indexOf("if (page === 'home')"), app.indexOf("if (page === 'settings')"));
  assert.doesNotMatch(homeBranch, /ACTIVIDAD COMERCIAL|Resumen de los registros actuales/);
});

test('the Clients KPI uses currently filtered activity records rather than the master client catalog', () => {
  const app = read('./App.jsx');
  assert.match(app, /opportunities: applyPipelineFilters\(opportunities\)/);
  assert.match(app, /initiatives: applyPipelineFilters\(initiatives\)/);
  assert.match(app, /agreements: applyPipelineFilters\(agreements\)/);
  assert.match(app, /activeClients: countReferencedClients\(visibleClientActivity, kpiYear\)/);
  assert.doesNotMatch(app, /kpiClients\s*=\s*kpiRecords\(clients\)/);
});

test('operation link-check, training strategy and bulk objective failures keep inline errors and toast', () => {
  const operations = read('./OperationsUi.jsx');
  const training = read('./TrainingPanels.jsx');
  const people = read('./PeoplePage.jsx');
  assert.match(operations, /No se pudieron comprobar los vínculos del registro\.[\s\S]*?notice\(message, 'error'\)/);
  assert.ok(training.includes("onNotice?.(err?.message || 'No se pudo guardar la estrategia.', 'error')"));
  assert.ok(training.includes("else setError(err?.message || 'No se pudo guardar la estrategia.')"));
  assert.ok(people.includes("onNotice?.(err?.message || 'No se pudieron crear los objetivos.', 'error')"));
  assert.ok(people.includes("setError(err?.message || 'No se pudieron crear los objetivos.')"));
});
