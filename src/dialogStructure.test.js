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

test('uploaded HTML previews use a sandboxed isolated route and completed milestones keep calendar styling', () => {
  const app = read('./App.jsx');
  const preview = app.slice(app.indexOf('function UploadedHtmlPreviewPage('), app.indexOf('function ResourcePage('));
  assert.match(preview, /src=\{`\/api\/resources\/previews\/\$\{encodeURIComponent\(document\.id\)\}`\}/);
  assert.match(preview, /sandbox=""/);
  assert.doesNotMatch(preview, /srcDoc/);
  const calendar = read('./Calendar.jsx');
  assert.match(calendar, /event\.completed \? ' calendar-event-completed'/);
  assert.match(calendar, /event\.isMilestone && event\.milestoneId && onToggleMilestone/);
  assert.match(calendar, /\{action\}<\/button>/);
  const recordActions = read('./RecordActions.jsx');
  assert.match(recordActions, /milestone\.completed \? 'Reabrir' : 'Completar'/);
  const css = read('./styles.css');
  assert.match(css, /\.calendar-event-completed[^}]*--cal-dot:\s*#98a2b3/);
  assert.match(css, /\.calendar-event-completed \.calendar-event-label[^}]*text-decoration:\s*line-through/);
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

test('opportunity milestone date picker persists the selected milestone rather than a duplicate date', () => {
  const app = read('./App.jsx');
  assert.doesNotMatch(app, /<label className="form-field">Próximo hito/);
  assert.match(app, /Fecha próximo hito<input type="date" value=\{milestoneDate\} onChange=\{\(event\) => void changeMilestoneDate\(event\.target\.value\)\}/);
  assert.match(app, /updateMilestone\(selectedMilestone\.id, \{ dueDate: date \}\)/);
  assert.match(app, /Añade un hito en «Notas y acciones» para definir esta fecha/);
});

test('initiative, opportunity and Cross-selling table/list rows show compact stage progress and labels', () => {
  const app = read('./App.jsx');
  const css = read('./styles.css');
  assert.match(app, /const tableOnly = page === 'crossSelling'/);
  assert.match(app, /content = <InitiativeTable tableId=\{`\$\{tableOnly \? 'cross-selling' : 'initiatives'\}/);
  assert.match(app, /tableOnly \? 'cross-selling' : 'initiatives'/);
  assert.match(app, /function InitiativeTable\(/);
  assert.match(app, /function InitiativeList\(/);
  assert.match(app, /function InitiativeTable\([\s\S]*?<CompactStageProgress stages=\{initiativeStages\} selectedStage=\{item\.stage\} \/>/);
  assert.match(app, /function InitiativeList\([\s\S]*?<CompactStageProgress stages=\{initiativeStages\} selectedStage=\{item\.stage\} \/>/);
  assert.match(app, /function OpportunityRows\([\s\S]*?<CompactStageProgress stages=\{stages\} selectedStage=\{item\.stage\} \/>/);
  assert.match(app, /cellClassName: 'compact-stage-cell', render: \(item\) => <CompactStageProgress stages=\{stages\} selectedStage=\{item\.stage\} \/>/);
  assert.match(app, /function CompactStageProgress\(\{ stages: stageList, selectedStage \}\)/);
  assert.match(app, /current\?\.tone \|\| 'gray'/);
  assert.match(app, /title=\{current\?\.label \|\| 'Sin definir'\}>\{current\?\.label \|\| 'Sin definir'\}/);
  assert.match(css, /\.compact-stage-progress \.stage-progress \{[^}]*height: 6px/);
  assert.match(css, /\.compact-stage-chip \{[^}]*font-size: 11px/);
  assert.match(css, /\.opportunity-management-table \.compact-stage-cell \{[^}]*min-width: 120px/);
});

test('Resources uses accessible modals and routes HTML rows to isolated previews', () => {
  const app = read('./App.jsx');
  assert.match(app, /function ResourcesPage\(\{ onNavigate, onPreview, user, onCatalogChange \}\)/);
  assert.match(app, /ResourcesPage onNavigate=\{navigate\} onPreview=\{setResourcePreview\} user=\{user\} onCatalogChange=\{setResourceCatalog\}/);
  assert.match(app, /user\?\.profile\?\.id === ADMIN_PROFILE_ID/);
  assert.match(app, /uploadResourceDocument\(form\.file, displayTitle\)/);
  assert.match(app, /createResourceLink\(\{ title: displayTitle, url: form\.url \}\)/);
  assert.match(app, /updateResourceLink\(item\.id, \{ title: displayTitle, url: form\.url \}\)/);
  assert.match(app, /updateResourceDocumentTitle\(item\.id, displayTitle\)/);
  assert.match(app, /replaceResourceDocument\(item\.id, replacementFile, displayTitle\)/);
  assert.match(app, /updateBuiltinResource\(item\.id/);
  assert.match(app, /deleteBuiltinResource\(item\.id\)/);
  assert.match(app, /<ResizableDialog kind="resource-management"/);
  assert.match(app, /onCancel=\{\(event\) => \{ event\.preventDefault\(\); if \(!busy\) setModal\(null\); \}\}/);
  assert.match(app, /modal\?\.mode === 'delete'/);
  assert.match(app, /item\.builtin \? onNavigate\(item\.id\) : onPreview\(item\)/);
  assert.match(app, /item\.builtin \|\| isHtml\(item\)[\s\S]*?<button type="button" className="resource-list-item"/);
  assert.match(app, /: <a className="resource-list-item" href=\{`\/api\/resources\/files\/\$\{encodeURIComponent\(item\.id\)\}`\} download>/);
  assert.match(app, /src=\{`\/api\/resources\/previews\/\$\{encodeURIComponent\(document\.id\)\}`\}/);
  assert.match(app, /sandbox=""/);
  assert.match(app, /document\.displayTitle \|\| document\.fileName/);
  assert.doesNotMatch(app, />Vista previa<\/button>/);
  assert.match(app, /Editar documento interno/);
  assert.match(app, /Editar enlace externo/);
  assert.match(app, /isAdministrator && editingSections\[item\.kind === 'document' \? 'documents' : 'links'\] && <div className="resource-admin-actions">/);
  assert.match(app, /const isHtml = \(item\) => item\.builtin \? Boolean\(item\.resource\) : \/\\.html\?\$\/i\.test\(item\.fileName\)/);
  assert.match(app, /Documentos internos/);
  assert.match(app, /Enlaces externos/);
});

test('managed document rows show the display title without a filename subtitle', () => {
  const app = read('./App.jsx');
  const resources = app.slice(app.indexOf('function ResourcesPage('), app.indexOf('function UploadedHtmlPreviewPage('));
  const listStart = resources.indexOf('<ul className="resource-list" id="resource-documents-list">');
  const documentRows = resources.slice(listStart, resources.indexOf('</ul>', listStart));

  assert.match(resources, /resources\.documents\.map\(\(item\) => \(\{ \.\.\.item, title: item\.displayTitle \|\| item\.fileName, kind: 'document'/);
  assert.match(documentRows, /className="resource-list-label">\{resourceName\(item\)\}/);
  assert.doesNotMatch(documentRows, /resource-list-filename|item\.fileName/);
});

test('resource edit controls are opt-in per section and deletion only runs from confirmation', () => {
  const app = read('./App.jsx');
  const resources = app.slice(app.indexOf('function ResourcesPage('), app.indexOf('function UploadedHtmlPreviewPage('));
  assert.match(resources, /useState\(\{ documents: false, links: false \}\)/);
  assert.match(resources, /Añadir documento<\/button><button type="button" className="button button-secondary" aria-pressed=\{editingSections\.documents\} aria-controls="resource-documents-list" onClick=\{\(\) => toggleResourceEditing\('document'\)\}>\{editingSections\.documents \? 'Finalizar edición' : 'Editar'\}/);
  assert.match(resources, /Añadir enlace<\/button><button type="button" className="button button-secondary" aria-pressed=\{editingSections\.links\} aria-controls="resource-links-list" onClick=\{\(\) => toggleResourceEditing\('link'\)\}>\{editingSections\.links \? 'Finalizar edición' : 'Editar'\}/);
  assert.match(resources, /if \(isEditing && modal\?\.mode === 'edit' && modal\.item\.kind === kind\) \{\s*setModal\(null\);\s*setReplacementFile\(null\);/);

  const deletion = resources.slice(resources.indexOf('const deleteResource = async () =>'), resources.indexOf('const builtins ='));
  assert.match(deletion, /if \(modal\?\.mode !== 'delete' \|\| !modal\.item \|\| busy \|\| !isAdministrator\) return;/);
  const confirmation = resources.slice(resources.indexOf("{modal?.mode === 'delete' ?"), resources.indexOf(': modal && <form'));
  const cancelButton = confirmation.match(/<button\b(?:(?!<\/button>)[\s\S])*?onClick=\{\(\) => setModal\(null\)\}(?:(?!<\/button>)[\s\S])*?>Cancelar<\/button>/)?.[0] || '';
  assert.match(cancelButton, /onClick=\{\(\) => setModal\(null\)\}/);
  assert.doesNotMatch(cancelButton, /deleteResource|deleteBuiltinResource|deleteResourceDocument|deleteResourceLink/);
  assert.match(confirmation, /onClick=\{\(\) => void deleteResource\(\)\}/);
  assert.match(confirmation, /className="resource-delete-identity" id="resource-delete-identity"/);
  assert.match(confirmation, /modal\.item\.kind === 'document' \? 'Documento interno' : 'Enlace externo'/);
  assert.match(confirmation, /className="button button-danger-solid resource-delete-confirm-button"[\s\S]*?disabled=\{busy\}/);
  assert.equal((resources.match(/deleteResource\(\)/g) || []).length, 1, 'only the confirmation action invokes the guarded deletion handler');
  assert.doesNotMatch(confirmation, /deleteBuiltinResource\(|deleteResourceDocument\(|deleteResourceLink\(/);
  assert.match(resources, /aria-describedby=\{modal\?\.mode === 'delete' \? 'resource-delete-description resource-delete-identity resource-delete-warning' : undefined\}/);
});

test('all requested table listings render bold object titles without changing their sortable values', () => {
  const app = read('./App.jsx');
  const css = read('./styles.css');
  assert.match(app, /value: \(item\) => item\.title, render: \(item\) => <button className="table-title"[\s\S]*?<strong className="table-object-title">\{item\.title\}<\/strong><\/button>/);
  assert.match(app, /value: \(item\) => item\.title, render: \(item\) => \(archived \? <strong className="table-object-title">\{item\.title\}<\/strong> : <button className="table-title"[\s\S]*?<strong className="table-object-title">\{item\.title\}<\/strong><\/button>\)/);
  assert.match(app, /id: 'title', label: 'Acuerdo', value: \(item\) => item\.title, render: \(item\) => <strong className="table-object-title">\{item\.title\}<\/strong>/);
  assert.match(css, /\.initiative-table \.table-title \{[^}]*font-weight: 800 !important/);
  assert.match(css, /\.data-table \.table-object-title \{[^}]*font-weight: 800/);
});

test('shared layout and resource controls stay bounded at zoomed widths without wrapping table actions', () => {
  const css = read('./styles.css');
  const sizes = read('./dialogSize.js');
  assert.match(css, /@media \(min-width: 901px\) and \(max-width: 1120px\)/);
  assert.match(css, /\.sidebar \{ width: 232px; \}[\s\S]*?\.main-area \{ margin-left: 232px; \}/);
  assert.match(css, /\.topbar \{ height: auto; min-height: 68px; flex-wrap: wrap/);
  assert.match(css, /\.page-heading \{ align-items: flex-start; flex-wrap: wrap; \}/);
  assert.match(css, /\.calendar-week-view \{ grid-template-columns: 1fr; \}/);
  assert.match(css, /\.resource-page-bar \{ display: flex; flex-wrap: wrap/);
  assert.match(css, /\.resource-row-main \{ min-width: 0; display: grid/);
  assert.match(css, /\.resource-modal-actions \{ flex-wrap: wrap; \}/);
  assert.match(css, /\.resource-dialog \{ min-width: min\(280px, calc\(100vw - 24px\)\); \}/);
  assert.match(css, /\.resource-section-actions \{ display: flex; flex-wrap: nowrap/);
  assert.match(css, /\.resource-section-actions > \.button \{ flex: 0 0 auto; white-space: nowrap; \}/);
  assert.match(css, /\.resource-sections \{[^}]*max-width: 1280px/);
  assert.match(css, /\.resource-delete-actions \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.resource-delete-actions \{ grid-template-columns: 1fr; \}/);
  assert.match(sizes, /export const MIN_DIALOG_WIDTH = 280/);
  assert.match(sizes, /const upper = Math\.max\(1, Math\.min\(max, viewportWidth - 24\)\)/);
  assert.match(css, /td\.master-actions\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(css, /\.list-view, \.table-wrap\s*\{[^}]*overflow:\s*auto/);
});

test('initiative and opportunity dialogs show a controlled bar for their own ordered stages', () => {
  const app = read('./App.jsx');
  const css = read('./styles.css');
  assert.match(app, /<StageProgress stages=\{stages\} selectedStage=\{form\.stage\} \/>/);
  assert.match(app, /<StageProgress stages=\{initiativeStages\} selectedStage=\{form\.stage\} \/>/);
  assert.match(app, /function StageProgress\(\{ stages: stageList, selectedStage \}\)/);
  assert.match(app, /title=\{stage\.label\}/);
  assert.match(app, /value=\{form\.stage\} onChange=\{\(event\) => update\('stage', event\.target\.value\)\}/);
  assert.match(css, /\.stage-progress \{[^}]*height: 8px;[^}]*gap: 4px;[^}]*margin: 12px 0 16px/);
  assert.match(css, /\.stage-progress-segment \{[^}]*border: 1px solid #000;[^}]*border-radius: 2px/);
  assert.match(css, /\.stage-progress-segment\.previous \{ background: #BAE6FD; \}/);
  assert.match(css, /\.stage-progress-segment\.selected \{ background: #2563EB; \}/);
});

test('CRM page headers keep actions and filtered counts together while filters stay in their own row', () => {
  const app = read('./App.jsx');
  const projects = read('./ProjectsPage.jsx');
  const ui = read('./OperationsUi.jsx');
  assert.match(ui, /export function PageHeader\(/);
  assert.match(app, /<PageHeader title=\{title\} subtitle=\{subtitle\} countLabel=\{/);
  assert.match(app, /VIEW_SWITCH_OPTIONS = \[\['kanban', 'Kanban'\], \['table', 'Tabla'\], \['list', 'Lista'\]\]/);
  assert.match(app, /!tableOnly && <ViewSwitch/);
  assert.match(app, /<div className="record-filters-toolbar">/);
  assert.match(projects, /countLabel: `\$\{rows\.length\} \$\{rows\.length === 1 \? 'proyecto' : 'proyectos'\}`/);
  assert.match(projects, /onCreate: access\.canEdit \? \(\) => actions\.setEditing\(\{\}\) : null/);
  assert.match(projects, /showCount=\{false\} showCreate=\{false\}/);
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
  // Row 1: Clientes, Iniciativas activas, Oportunidades activas, Acuerdos Marco.
  // Row 2: Pipeline abierto, Pipeline ponderado (both from PipelineQeKpi), Importe ganado €, Proyectos.
  const cards = app.slice(app.indexOf('function PipelineKpiCards('), app.indexOf('function UpcomingActionsPanel('));
  const order = ['label="Clientes"', 'label="Iniciativas activas"', 'label="Oportunidades activas"', 'label="Acuerdos Marco"', '<PipelineQeKpi ', 'label="Importe ganado €"', 'label="Proyectos"']
    .map((marker) => cards.indexOf(marker));
  assert.ok(order.every((index) => index > 0), 'every KPI card is rendered');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'KPI cards follow the two-row order');
});

test('validity/expiry dates render their countdown chip without changing the sorted value', () => {
  const css = read('./styles.css');
  assert.match(css, /\.expiry-chip-warning\s*\{[^}]*color:\s*#8a4b00/);
  assert.match(css, /\.expiry-chip-danger\s*\{[^}]*color:\s*#9b1c1c/);
  assert.match(read('./OperationsUi.jsx'), /className=\{`expiry-chip expiry-chip-\$\{countdown\.tone\}`\} title=\{countdown\.title\}/);
  const app = read('./App.jsx');
  assert.match(app, /id: 'endDate', label: 'Fin de vigencia', type: 'date', value: \(item\) => item\.endDate, render: \(item\) => <DateWithExpiry date=\{item\.endDate\} expiryDate=\{agreementExpiryDate\(item\)\} \/>/);
  assert.match(app, /label: 'Fin de vigencia', value: agreement\.endDate \? <DateWithExpiry/);
  assert.match(read('./TrainingPanels.jsx'), /id: 'renewalDate', label: 'Fecha de renovación', type: 'date', value: \(row\) => row\.renewalDate,\s*render: \(row\) => <DateWithExpiry date=\{row\.renewalDate\} expiryDate=\{certificationExpiryDate\(row, byId\.get\(row\.courseId\)\)\}/);
  assert.match(read('./PeoplePage.jsx'), /\.\.\.dateColumn\('expiryDate', 'Fecha de caducidad'\), render: \(row\) => <DateWithExpiry date=\{row\.expiryDate\} \/>/);
});

test('next action dates render the next-action chip in tables, details, cards and Inicio', () => {
  assert.match(read('./styles.css'), /\.expiry-chip-neutral\s*\{[^}]*color:\s*#4f5967/);
  const ui = read('./OperationsUi.jsx');
  assert.match(ui, /export function NextActionDate\(/);
  assert.match(ui, /isOpenActionRecord\(recordType, record\)/);
  const app = read('./App.jsx');
  assert.match(app, /label: 'Próxima acción', type: 'date', value: \(item\) => item\.nextActionDate, render: \(item\) => <NextActionDate record=\{item\} recordType="opportunity" archived=\{archivedView\} \/>/);
  assert.match(app, /render: \(item\) => <NextActionDate record=\{item\} recordType="initiative" archived=\{archived\} \/>/);
  assert.match(app, /render: \(item\) => <NextActionDate record=\{item\} recordType="agreement" \/>/);
  assert.match(app, /label: 'Fecha próxima acción', value: agreement\.nextActionDate \? <NextActionDate record=\{agreement\} recordType="agreement" \/>/);
  assert.match(app, /<span className="sr-only">Próxima acción: <\/span><NextActionDate record=\{record\} recordType="opportunity" \/>/);
  assert.match(app, /<span className=\{`expiry-chip expiry-chip-\$\{item\.countdown\.tone\}`\}>\{item\.countdown\.label\}<\/span>/);
  const projects = read('./ProjectsPage.jsx');
  assert.match(projects, /\.\.\.dateColumn\('nextActionDate', 'Fecha próxima acción'\), render: \(row\) => <NextActionDate record=\{row\} recordType="delivery_project" \/>/);
  assert.match(projects, /label: 'Fecha próxima acción', value: detail\.nextActionDate \? <NextActionDate record=\{detail\} recordType="delivery_project" \/>/);
});

test('compliance warning pill is a distinct amber, not the red-like orange', () => {
  const css = read('./styles.css');
  assert.match(css, /\.status-pill\.warning \{ background: #fff3c4; color: #8a5a00; \}/);
});

test('Datos Maestros › Clientes shows a sortable "Vínculos" column', () => {
  const app = read('./App.jsx');
  assert.match(app, /linkSources=\{\{ opportunities, initiatives, agreements, deliveryProjects \}\}/);
  assert.match(app, /\{ id: 'clientLinks', label: 'Vínculos', type: 'number'/);
});

test('Resources uses modal management, built-in overrides, and isolated HTML preview routes', () => {
  const app = read('./App.jsx');
  const resources = app.slice(app.indexOf('function ResourcesPage('), app.indexOf('function UploadedHtmlPreviewPage('));
  assert.match(resources, /function ResourcesPage\(\{ onNavigate, onPreview, user, onCatalogChange \}\)/);
  assert.match(resources, /const openAddDocument = \(\) => \{ setForm\(\{ title: '', url: '', file: null \}\); setModal\(\{ mode: 'add-document' \}\); \};/);
  assert.match(resources, /const openAddLink = \(\) => \{ setForm\(\{ title: '', url: '', file: null \}\); setModal\(\{ mode: 'add-link' \}\); \};/);
  assert.match(resources, /const beginResourceEdit = \(item\) => \{/);
  assert.match(resources, /const requestDelete = \(item\) => setModal\(\{ mode: 'delete', item \}\);/);
  assert.match(resources, /<ResizableDialog kind="resource-management"/);
  assert.match(resources, /modal\?\.mode === 'delete'/);
  assert.match(resources, /modal\.mode === 'add-document' \? 'Añadir documento interno' : modal\.mode === 'add-link' \? 'Añadir enlace externo' : modal\.item\.kind === 'link' \? 'Editar enlace externo' : 'Editar documento interno'/);
  assert.match(resources, /\{modal\.mode === 'add-link' \|\| \(modal\.mode === 'edit' && modal\.item\.kind === 'link'\) \? 'Título del enlace' : 'Título para mostrar'\}<input autoFocus type="text" value=\{form\.title\} maxLength="200"[\s\S]*?required \/>/);
  assert.match(resources, /const builtins = RESOURCE_SECTIONS\.flatMap\(\(section\) => section\.items\)/);
  assert.match(resources, /const override = resources\.builtins\[item\.id\] \|\| \{\};/);
  assert.match(resources, /title: override\.title \|\| item\.label/);
  assert.match(resources, /const resourceName = \(item\) => item\.title \|\| item\.displayTitle/);
  assert.match(resources, /replaceBuiltinResourceDocument\(item\.id, replacementFile, displayTitle\)/);
  assert.match(resources, /updateBuiltinResource\(item\.id, item\.kind === 'link' \? \{ title: displayTitle, url: form\.url \} : \{ title: displayTitle \}\)/);
  assert.match(resources, /deleteBuiltinResource\(item\.id\)/);
  assert.match(resources, /item\.builtin \? onNavigate\(item\.id\) : onPreview\(item\)/);
  assert.match(app, /resourcePreview\s*\? <UploadedHtmlPreviewPage document=\{resourcePreview\}/);
  assert.match(app, /<iframe className=\{`resource-frame\$\{loaded \? ' loaded' : ''\}`\} src=\{`\/api\/resources\/previews\/\$\{encodeURIComponent\(document\.id\)\}`\} title=\{document\.displayTitle \|\| document\.fileName\} sandbox=""/);
  assert.match(app, /document\.displayTitle \|\| document\.fileName/);
  assert.match(app, /label: staticOverride\?\.title \|\| staticResource\.label/);
  assert.match(app, /resourcePreview && <a className="button button-secondary" href=\{`\/api\/resources\/previews\/\$\{encodeURIComponent\(resourcePreview\.id\)\}`\} target="_blank" rel="noopener noreferrer">/);
  assert.match(app, /resourcePage && <a className="button button-secondary" href=\{resourcePage\.previewSrc \|\| resourcePage\.href \|\| resourcePage\.resource\} target="_blank" rel="noopener noreferrer">/);
  assert.match(app, /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(resources, /resource-admin-form/);
});
