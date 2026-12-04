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

test('table action buttons keep intrinsic sizing inside scrollable tables', () => {
  const css = read('./styles.css');
  assert.match(css, /\.master-actions \.button\s*\{[^}]*flex:\s*0 0 auto/);
  assert.match(css, /\.list-view, \.table-wrap\s*\{[^}]*overflow:\s*auto/);
});

test('every Acciones cell stays a content-sized table cell with its buttons inline', () => {
  const css = read('./styles.css');
  // One global rule, not per table: every DataTable and hand-written table share it.
  const rule = css.match(/(?:^|\n)td\.master-actions\s*\{([^}]*)\}/);
  assert.ok(rule, 'td.master-actions has a global rule');
  assert.match(rule[1], /display:\s*table-cell/);
  assert.match(rule[1], /width:\s*1%/);
  assert.match(rule[1], /min-width:\s*max-content/);
  assert.match(rule[1], /white-space:\s*nowrap/);
  assert.match(css, /td\.master-actions > \* \+ \*\s*\{[^}]*margin-left:\s*4px/);
  assert.match(css, /\.data-table th\.actions-header\s*\{[^}]*white-space:\s*nowrap/);
  // A flex or wrapping Acciones cell is what made the buttons overlap.
  assert.doesNotMatch(css, /\.master-actions\s*\{[^}]*display:\s*flex/);
  assert.doesNotMatch(css, /\.master-actions\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.doesNotMatch(css, /\.(initiative|agreements)-table td\.master-actions/);
  assert.match(read('./App.jsx'), /label: 'Acciones', className: 'master-actions'/);
  assert.match(read('./OperationsUi.jsx'), /label: 'Acciones', className: 'master-actions'/);
  assert.match(read('./PeoplePage.jsx'), /<td className="master-actions">/);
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

test('Informes export to Excel/PDF instead of printing and keep failures inside the report', () => {
  const reports = read('./Reports.jsx');
  const app = read('./App.jsx');
  for (const file of ['./Reports.jsx', './CategoryReports.jsx', './App.jsx', './PeoplePage.jsx', './ProjectsPage.jsx', './TrainingPanels.jsx']) {
    assert.doesNotMatch(read(file), /window\.print\(\)|Imprimir/, `${file} has no print control`);
  }
  assert.match(reports, /<ExportMenu options=\{\[\{ id: 'xlsx', label: 'Excel'[^\]]*\{ id: 'pdf', label: 'PDF'/);
  // The monthly report used an undefined `navigate`, which threw while rendering the whole page.
  assert.match(reports, /<MonthlyReportView entry=\{report\.entry\} onNavigate=\{navigateTo\} \/>/);
  assert.doesNotMatch(reports, /onNavigate=\{navigate\}/);
  assert.match(reports, /<ReportErrorBoundary key=\{period\}[^>]*><MonthlyReportView/);
  assert.match(app, /<ReportErrorBoundary message="[^"]+" resetLabel="Reintentar" onReset=\{\(\) => \{\}\}><ReportsPage /);
});

test('Informes > Formación years expand accessibly in place', () => {
  const reports = read('./CategoryReports.jsx');
  assert.match(reports, /<TabStrip tabs=\{TRAINING_REPORT_TABS\}/);
  assert.match(reports, /className="report-expand-button" aria-expanded=\{open\} aria-controls=\{detailId\}/);
  assert.match(reports, /<tr id=\{detailId\} className="report-detail-row" hidden=\{!open\}>/);
  assert.match(read('./PeoplePage.jsx'), /plan-progress-\$\{planProgressTone\(row\.progress\)\}/);
});

test('Informes > Formación cards open the exact rows; target panels show a clearable "Filtro aplicado"', () => {
  const reports = read('./CategoryReports.jsx');
  const people = read('./PeoplePage.jsx');
  const training = read('./TrainingPanels.jsx');
  assert.match(reports, /trainingReportCards\(rows, \{ tab, today, totalCount: tabRows\.length \}\)/);
  assert.match(reports, /card\.value \? trainingNavigationTarget\(card\.records/, 'cards at 0 are not clickable');
  assert.match(reports, /filter: \{ certificationIds, planIds \}/);
  assert.match(people, /trainingNavigationFilters\(subtab, peopleNavigation\.filter \|\| \{\}\)/);
  assert.match(people, /<ReportRecordFilter count=\{recordIds\.length\} singular="fila del plan"/);
  assert.match(training, /<ReportRecordFilter count=\{recordIds\.length\} singular="certificación"/);
  assert.match(training, /<span className="status-pill report-record-filter-chip">Filtro aplicado<\/span>/);
  assert.match(training, /aria-label="Quitar el filtro aplicado desde Informes y ver todos los registros">Quitar filtro<\/button>/);
});

test('Personas > Vacaciones uses a padded panel with action cards', () => {
  const people = read('./PeoplePage.jsx');
  assert.match(people, /<div className="vacations-body">/);
  assert.equal((people.match(/<article className="vacations-card"/g) || []).length, 2);
  assert.match(people, /<ExternalLink className="button button-primary" url=\{VACATIONS_URL\} label="Lista de vacaciones" \/>/);
  assert.match(read('./styles.css'), /\.vacations-body \{[^}]*padding: 0 20px 20px;/);
});

test('Inicio KPI cards share the row height and the opportunity breakdown floats without clipping', () => {
  const css = read('./styles.css');
  const app = read('./App.jsx');
  assert.match(css, /\.kpi-grid \{[^}]*align-items: stretch;/);
  assert.match(css, /\.kpi-card-popover-host \{[^}]*overflow: visible;/);
  assert.match(css, /\.kpi-breakdown \{[^}]*position: absolute;[^}]*width: max-content;/);
  assert.match(app, /function KpiBreakdown\(/);
  assert.match(app, /event\.key === 'Escape'/);
  assert.match(app, /className="kpi-card-popover-host"/);
});

test('Inicio shows eight equal KPI cards in a 4 × 2 grid with separate pipeline cards', () => {
  const css = read('./styles.css');
  const app = read('./App.jsx');
  assert.match(css, /\.kpi-grid \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
  assert.doesNotMatch(css, /kpi-card-split|kpi-split-/);
  assert.match(app, /<Kpi icon="chart" color="green" label="Pipeline abierto"/);
  assert.match(app, /<Kpi icon="chart" color="orange" label="Pipeline ponderado"/);
});
