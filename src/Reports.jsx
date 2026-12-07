import { Component, useEffect, useMemo, useRef, useState } from 'react';
import { getLiveMonthlyReport, getMonthlyAggregates, getMonthlySnapshot, listMonthlySnapshots } from './api.js';
import { opportunityOutcomes } from './data.js';
import { formatCurrency } from './money.js';
import { isActiveInitiative } from './initiatives.js';
import { MISSING_TYPE_BREAKDOWN_ID, availableYears, opportunityTypeBreakdown } from './pipelineMetrics.js';
import { MISSING_OPPORTUNITY_TYPE_FILTER, OPEN_OUTCOME_FILTER } from './pipelineFilters.js';
import { computePipelineQe } from './pipelineSummary.js';
import { monthFilterRange, normalizeMonthlyReport, reportOutcomeColumns, summarizeOpportunityOutcomes } from './reportMetrics.js';
import { REPORT_TABS, resolveNavigationTarget } from './navigation.js';
import { loadReportTab, saveReportTab } from './preferences.js';
import { ExportMenu, TabStrip } from './OperationsUi.jsx';
import { useNotice } from './NoticeContext.jsx';
import { toLocalIsoDate } from './calendar.js';
import { PDF_MIME, XLSX_MIME, buildPdf, buildXlsx, downloadFile } from './exportFiles.js';
import { extractReportExport, reportExportFilename, reportExportPdfDocument, reportExportSheets } from './reportExport.js';
import { usePermissions } from './PermissionsContext.jsx';
import { REPORT_TAB_MODULES, filterTabsByModule } from './permissions.js';
import { AgreementsReport, InitiativesReport, OpportunitiesReport, PeopleReport, ProjectsReport, ServicesReport, TrainingReport } from './CategoryReports.jsx';

const LIVE_PERIOD = 'live';
const TYPE_COLUMNS = [['tender', 'Pliego'], ['offer', 'Oferta'], ['staffing', 'Dotación de personal'], [MISSING_TYPE_BREAKDOWN_ID, 'Sin tipo']];

function typeFilterValue(typeId) {
  return typeId === MISSING_TYPE_BREAKDOWN_ID ? MISSING_OPPORTUNITY_TYPE_FILTER : typeId;
}

/** A metric that navigates to the list behind it. */
function MetricButton({ label, value, detail, onClick, tone = 'blue' }) {
  const className = `report-metric report-metric-${tone}`;
  const content = <><span className="report-metric-label">{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</>;
  return onClick
    ? <button type="button" className={className} onClick={onClick} aria-label={`${label}: ${value}. Ver el detalle`}>
      {content}
    </button>
    : <div className={className}>{content}</div>;
}

/** A number inside a table cell that navigates to its list. */
function CellLink({ value, label, onClick }) {
  if (!onClick) return <span>{value}</span>;
  return <button type="button" className="report-cell-link" onClick={onClick} aria-label={`${label}: ${value}`}>{value}</button>;
}

function formatDateTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('es-ES', { dateStyle: 'long', timeStyle: 'short' });
}

function ReportTable({ caption, headers, rows, empty = 'Sin registros.', onRowClick, isRowClickable = null }) {
  return <div className="report-table-wrap">
    <table className="report-table">
      <caption>{caption}</caption>
      <thead><tr>{headers.map((header) => <th key={header} scope="col">{header}</th>)}</tr></thead>
      <tbody>
        {rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}>{onRowClick && cellIndex === 0 && (!isRowClickable || isRowClickable(row, index)) ? <button type="button" className="report-cell-link" onClick={() => onRowClick(row, index)} aria-label={`${caption}: ${cell}. Ver el detalle`}>{cell}</button> : cell}</td>)}</tr>)}
        {rows.length === 0 && <tr><td colSpan={headers.length} className="report-empty">{empty}</td></tr>}
      </tbody>
    </table>
  </div>;
}

function MonthlyReportView({ entry, onNavigate }) {
  const report = normalizeMonthlyReport(entry?.report);
  if (!report) {
    return <p className="empty-state" role="alert">Los datos del informe mensual no tienen el formato esperado. Puedes seguir consultando las otras pestañas.</p>;
  }
  const results = report.opportunities.results;
  const outcomeLabel = Object.fromEntries(opportunityOutcomes.map((outcome) => [outcome.id, outcome.label]));
  const initiativeRows = (list) => list.map((item) => [item.id, item.title, item.stageLabel]);
  const opportunityRows = (list) => list.map((item) => [item.id, item.title, item.client, item.typeLabel, formatCurrency(item.amount), formatCurrency(item.qeAmount)]);
  const opportunityHeaders = ['ID', 'Título', 'Cliente', 'Tipo', 'Importe', 'Importe QE'];
  const opportunityIds = (items) => items?.length ? items.map((item) => item.id).join(',') : '';
  const openPipelineRecords = (items, extra = {}) => items?.length ? () => onNavigate('pipeline', { filters: { recordIds: opportunityIds(items), ...extra } }) : null;
  const openPipelineIds = (ids) => ids?.length ? () => onNavigate('pipeline', { filters: { recordIds: ids.join(',') } }) : null;
  const openInitiativeRecords = (items) => items?.length ? () => onNavigate('initiatives', { initiativeFilters: { recordIds: items.map((item) => item.id) } }) : null;
  const openAgreementRecords = (items) => items?.length ? () => onNavigate('agreements', { agreementFilters: { recordIds: items.map((item) => item.id) } }) : null;
  const monthRange = monthFilterRange(report.period);
  const periodRange = { createdFrom: monthRange.from, createdTo: monthRange.to };

  return <article className="monthly-report print-area" aria-label={`Informe mensual de ${report.label}`}>
    <header className="monthly-report-heading">
      <div>
        <div className="eyebrow">INFORME MENSUAL · QUALITY ENGINEERING</div>
        <h2>{report.label}</h2>
        <p>{entry.live ? `Mes en curso, calculado en vivo el ${formatDateTime(entry.generatedAt)}. Puede cambiar hasta el cierre del mes.` : `Instantánea guardada el ${formatDateTime(entry.generatedAt)}. No cambia aunque cambien los datos.`}</p>
      </div>
    </header>

    <section className="report-section">
      <h3>Iniciativas</h3>
      <div className="report-figures">
        <MetricButton label="Iniciativas trabajadas" value={report.initiatives.worked.length} onClick={openInitiativeRecords(report.initiatives.worked)} />
        <MetricButton label="Iniciativas creadas" value={report.initiatives.created.length} onClick={openInitiativeRecords(report.initiatives.created)} />
        <MetricButton label="Iniciativas completadas" value={report.initiatives.completed.length} onClick={openInitiativeRecords(report.initiatives.completed)} />
      </div>
      <ReportTable caption="Iniciativas trabajadas en el mes" headers={['ID', 'Título', 'Etapa']} rows={initiativeRows(report.initiatives.worked)} onRowClick={(_row, index) => openInitiativeRecords([report.initiatives.worked[index]])?.()} />
      <ReportTable caption="Iniciativas creadas" headers={['ID', 'Título', 'Etapa']} rows={initiativeRows(report.initiatives.created)} onRowClick={(_row, index) => openInitiativeRecords([report.initiatives.created[index]])?.()} />
      <ReportTable caption="Iniciativas completadas" headers={['ID', 'Título', 'Etapa']} rows={initiativeRows(report.initiatives.completed)} onRowClick={(_row, index) => openInitiativeRecords([report.initiatives.completed[index]])?.()} />
    </section>

    <section className="report-section">
      <h3>Oportunidades generadas</h3>
      <div className="report-figures">
        <MetricButton label="Oportunidades generadas" value={report.opportunities.created.count} onClick={openPipelineRecords(report.opportunities.created.items, periodRange)} />
        <MetricButton label="Importe de oportunidades generadas" value={formatCurrency(report.opportunities.created.amount)} onClick={openPipelineRecords(report.opportunities.created.items, periodRange)} />
        <MetricButton label="Importe QE de oportunidades generadas" value={formatCurrency(report.opportunities.created.qeAmount)} onClick={openPipelineRecords(report.opportunities.created.items, periodRange)} />
      </div>
      <ReportTable caption="Por tipo" headers={['Tipo', 'Oportunidades', 'Importe', 'Importe QE']} rows={report.opportunities.created.byType.map((item) => [item.label, item.count, formatCurrency(item.amount), formatCurrency(item.qeAmount)])} onRowClick={(_row, index) => {
        const item = report.opportunities.created.byType[index];
        const list = report.opportunities.created.items.filter((opportunity) => opportunity.typeLabel === item.label);
        openPipelineRecords(list, periodRange)?.();
      }} isRowClickable={(_row, index) => report.opportunities.created.byType[index]?.count > 0} />
      <ReportTable caption="Detalle" headers={opportunityHeaders} rows={opportunityRows(report.opportunities.created.items)} onRowClick={(_row, index) => openPipelineRecords([report.opportunities.created.items[index]])?.()} />
    </section>

    <section className="report-section">
      <h3>Resultados del mes</h3>
      <p className="report-note">Fechados por la fecha estimada de cierre registrada en la etapa Resultado.</p>
      <div className="report-figures">
        {opportunityOutcomes.map((outcome) => <MetricButton key={outcome.id} label={`${outcome.label}s`} value={results[outcome.id].count} detail={`${formatCurrency(results[outcome.id].amount)} · QE ${formatCurrency(results[outcome.id].qeAmount)}`} onClick={openPipelineRecords(results[outcome.id].items, { outcome: outcome.id })} />)}
      </div>
      {opportunityOutcomes.map((outcome) => <ReportTable key={outcome.id} caption={`Oportunidades ${outcomeLabel[outcome.id].toLowerCase()}s`} headers={[...opportunityHeaders, 'Fecha resolución']} rows={results[outcome.id].items.map((item) => [...opportunityRows([item])[0], item.closeDate || '—'])} onRowClick={(_row, index) => openPipelineRecords([results[outcome.id].items[index]], { outcome: outcome.id })?.()} />)}
    </section>

    <section className="report-section">
      <h3>Pipeline abierto al cierre del mes</h3>
      <div className="report-figures">
        <MetricButton label="Oportunidades abiertas al cierre" value={report.pipeline.count} onClick={openPipelineIds(report.pipeline.opportunityIds)} />
        <MetricButton label="Pipeline abierto al cierre" value={formatCurrency(report.pipeline.qeAmount)} onClick={openPipelineIds(report.pipeline.opportunityIds)} />
        <MetricButton label="Pipeline ponderado al cierre" value={report.pipeline.weightedAmount === null ? '—' : formatCurrency(report.pipeline.weightedAmount)} onClick={openPipelineIds(report.pipeline.opportunityIds)} />
      </div>
    </section>

    <section className="report-section">
      <h3>Acuerdos Marco</h3>
      <ReportTable caption="Creados en el mes" headers={['ID', 'Título', 'Cliente', 'Fin de vigencia', 'Importe']} rows={report.agreements.created.map((item) => [item.id, item.title, item.client || '—', item.endDate || '—', formatCurrency(item.amount)])} onRowClick={(_row, index) => openAgreementRecords([report.agreements.created[index]])?.()} />
      <ReportTable caption={`Vencen en los ${report.agreements.horizonDays} días siguientes al cierre del mes`} headers={['ID', 'Título', 'Cliente', 'Fin de vigencia', 'Importe']} rows={report.agreements.endingSoon.map((item) => [item.id, item.title, item.client || '—', item.endDate || '—', formatCurrency(item.amount)])} onRowClick={(_row, index) => openAgreementRecords([report.agreements.endingSoon[index]])?.()} />
    </section>

    <section className="report-section">
      <ReportTable caption="Principales clientes por importe" headers={['Cliente', 'Oportunidades', 'Importe', 'Importe QE']} rows={report.topClients.map((item) => [item.client, item.count, formatCurrency(item.amount), formatCurrency(item.qeAmount)])} onRowClick={(row) => onNavigate('pipeline', { filters: { account: row[0] } })} />
    </section>
  </article>;
}

/**
 * Keeps a report failure inside the report: the broken view shows an alert (with an optional way
 * back) instead of unmounting the whole app. Remount it (change its `key`) to try again.
 */
export class ReportErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error) {
    console.error('Report view failed to render', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { message = 'No se pudo mostrar esta pestaña del informe. La navegación sigue disponible.', onReset, resetLabel = 'Volver al resumen' } = this.props;
    return <div className="board-state" role="alert"><p>{message}</p>{onReset && <button type="button" className="button button-secondary" onClick={() => { this.setState({ failed: false }); onReset(); }}>{resetLabel}</button>}</div>;
  }
}

/**
 * "Informes", one tab per view: clickable summary metrics, the per-month evolution of a year, the
 * monthly report (stored snapshots plus the live current month) and the category summaries
 * (Iniciativas, Acuerdos Marco, People, Formación, Proyectos). One shared "Exportar" control
 * exports the active tab to Excel or PDF.
 */
export default function ReportsPage({ opportunities, initiatives, agreements, towers, clients = [], services = [], currentYear, analyticsNavigation = null, onTabChange, onNavigate, onUnauthorized }) {
  const [storedTab, setTab] = useState(() => loadReportTab());
  // Category tabs need the view permission of the module they summarise; the summary tabs only "Informes".
  const { permissions, scopes } = usePermissions();
  const allowedByModules = permissions ? filterTabsByModule(REPORT_TABS, permissions, REPORT_TAB_MODULES) : REPORT_TABS;
  const visibleTabs = scopes?.reports === 'own'
    ? allowedByModules.filter((item) => item.id !== 'people' && item.id !== 'training')
    : allowedByModules;
  const tab = visibleTabs.some((item) => item.id === storedTab) ? storedTab : visibleTabs[0]?.id || 'summary';
  const pageRef = useRef(null);
  const notify = useNotice();
  const selectTab = (id) => { setTab(id); saveReportTab(id); onTabChange?.(id); };
  useEffect(() => {
    if (!analyticsNavigation?.tab) return;
    setTab(analyticsNavigation.tab);
    saveReportTab(analyticsNavigation.tab);
  }, [analyticsNavigation]);
  const [year, setYear] = useState(currentYear);
  const [selectedMonth, setSelectedMonth] = useState('all');
  const [aggregates, setAggregates] = useState({ status: 'loading', data: null });
  const [snapshots, setSnapshots] = useState([]);
  const [period, setPeriod] = useState(LIVE_PERIOD);
  const [report, setReport] = useState({ status: 'loading', entry: null });

  const handleError = (err, setter) => {
    if (err?.status === 401) onUnauthorized?.();
    else setter(err?.message || 'No se pudo cargar el informe.');
  };

  useEffect(() => {
    let cancelled = false;
    setAggregates((current) => ({ ...current, status: 'loading' }));
    getMonthlyAggregates(year)
      .then((data) => { if (!cancelled) setAggregates({ status: 'ready', data }); })
      .catch((err) => { if (!cancelled) handleError(err, (message) => setAggregates({ status: 'error', data: null, message })); });
    return () => { cancelled = true; };
  }, [year]);

  useEffect(() => {
    let cancelled = false;
    listMonthlySnapshots()
      .then((result) => { if (!cancelled) setSnapshots(result.snapshots || []); })
      .catch((err) => { if (!cancelled && err?.status === 401) onUnauthorized?.(); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReport({ status: 'loading', entry: null });
    const load = period === LIVE_PERIOD ? getLiveMonthlyReport() : getMonthlySnapshot(period);
    load
      .then((entry) => { if (!cancelled) setReport({ status: 'ready', entry: { ...entry, live: period === LIVE_PERIOD } }); })
      .catch((err) => { if (!cancelled) handleError(err, (message) => setReport({ status: 'error', entry: null, message })); });
    return () => { cancelled = true; };
  }, [period]);

  const activeOpportunities = useMemo(() => opportunities.filter((item) => !item.archivedAt), [opportunities]);
  const outcomes = useMemo(() => summarizeOpportunityOutcomes(activeOpportunities), [activeOpportunities]);
  const types = useMemo(() => opportunityTypeBreakdown(activeOpportunities), [activeOpportunities]);
  const towerRows = useMemo(() => towers.map((tower) => ({
    id: tower.id,
    name: tower.name,
    count: activeOpportunities.filter((item) => (item.towers || []).some((relation) => relation.id === tower.id)).length,
  })), [towers, activeOpportunities]);
  const maxTowerCount = Math.max(1, ...towerRows.map((item) => item.count));
  const years = availableYears([opportunities, initiatives], currentYear, year);
  // Every report link resolves through the same map as the sidebar, so retired ids and unknown
  // targets cannot leave the app on a page that does not exist.
  const navigateTo = (pageId, options = {}) => {
    const target = resolveNavigationTarget(pageId);
    onNavigate(target.page, options);
  };
  const pipeline = (filters = {}) => () => navigateTo('pipeline', { filters });

  const months = aggregates.data?.months || [];
  const maxMonthTotal = Math.max(1, ...months.map((month) => month.opportunities.total));
  const shownMonths = selectedMonth === 'all' ? months : months.filter((month) => month.period === selectedMonth);
  const totals = aggregates.data?.totals;
  // Exportar: the active tab exports what it shows (figures, charts, tables and selected filters).
  // Informes > Formación has its own Exportar with the full detail of its rows.
  const exportActiveTab = (format) => {
    try {
      const label = REPORT_TABS.find((item) => item.id === tab)?.label || 'Informe';
      const report = extractReportExport(pageRef.current, { title: `Informe · ${label}` });
      const today = toLocalIsoDate(new Date());
      if (format === 'pdf') downloadFile(buildPdf(reportExportPdfDocument(report)), reportExportFilename(label, today, 'pdf'), PDF_MIME);
      else downloadFile(buildXlsx(reportExportSheets(report)), reportExportFilename(label, today, 'xlsx'), XLSX_MIME);
    } catch {
      notify?.('No se pudo generar el archivo de exportación.', 'error');
    }
  };

  return <TabStrip tabs={visibleTabs} active={tab} onSelect={selectTab} label="Informes" className="report-tabs"><ReportErrorBoundary key={tab} onReset={() => selectTab('summary')}><div className="reports-page" ref={pageRef}>
    {tab !== 'training' && <div className="report-shell-actions no-print" data-export="skip">
      <ExportMenu options={[{ id: 'xlsx', label: 'Excel', onSelect: () => exportActiveTab('xlsx') }, { id: 'pdf', label: 'PDF', onSelect: () => exportActiveTab('pdf') }]} />
    </div>}
    {tab === 'summary' && <section className="report-block" aria-labelledby="report-summary-title">
      <div className="report-block-heading"><h2 id="report-summary-title">Resumen actual</h2><p>Registros activos del CRM QE. Pulsa una cifra para ver el listado.</p></div>
      <div className="report-metrics">
        <MetricButton label="Oportunidades abiertas" value={outcomes.open} detail="Sin resultado registrado" onClick={pipeline({ outcome: OPEN_OUTCOME_FILTER })} />
        <MetricButton label="Oportunidades ganadas" value={outcomes.won} tone="green" onClick={pipeline({ outcome: 'won' })} />
        <MetricButton label="Oportunidades perdidas" value={outcomes.lost} tone="gray" onClick={pipeline({ outcome: 'lost' })} />
        <MetricButton label="Oportunidades descartadas" value={outcomes.discarded} tone="gray" onClick={pipeline({ outcome: 'discarded' })} />
        <MetricButton label="En propuesta" value={activeOpportunities.filter((item) => item.stage === 'proposal').length} tone="amber" detail="Etapa Propuesta / Pliego" onClick={pipeline({ stage: 'proposal' })} />
        <MetricButton label="Pipeline abierto" value={formatCurrency(computePipelineQe(activeOpportunities.filter((item) => !item.outcome)))} tone="green" detail="Oportunidades abiertas" onClick={pipeline({ outcome: OPEN_OUTCOME_FILTER })} />
        <MetricButton label="Iniciativas activas" value={initiatives.filter(isActiveInitiative).length} tone="teal" detail="Sin completadas ni archivadas" onClick={() => navigateTo('initiatives', { initiativeFilters: { lifecycle: 'active' } })} />
        <MetricButton label="Acuerdos Marco activos" value={agreements.filter((item) => item.status === 'active').length} tone="violet" onClick={() => navigateTo('agreements', { agreementFilters: { status: 'active' } })} />
      </div>
      <div className="report-split">
        <div className="panel-card">
          <h3>Oportunidades por tipo</h3>
          <ul className="report-type-list">{types.map((item) => <li key={item.id}><span className={`status-pill opportunity-type-pill ${item.tone}${item.id === MISSING_TYPE_BREAKDOWN_ID ? ' missing' : ''}`}>{item.label}</span><CellLink value={item.count} label={`Oportunidades de tipo ${item.label}`} onClick={pipeline({ opportunityType: typeFilterValue(item.id) })} /></li>)}</ul>
        </div>
        <div className="panel-card">
          <h3>Oportunidades por Tower</h3>
          <div className="bar-chart">{towerRows.map((item) => <button type="button" className="bar-row report-bar-row" key={item.id} onClick={pipeline({ towerId: item.id })} aria-label={`${item.name}: ${item.count} oportunidades. Ver listado`}><span>{item.name}</span><div className="bar-track"><i style={{ width: `${Math.max(5, (item.count / maxTowerCount) * 100)}%` }} /></div><strong>{item.count}</strong></button>)}{towerRows.length === 0 && <p className="empty-state">No hay towers registradas.</p>}</div>
        </div>
      </div>
    </section>}

    {tab === 'monthly' && <section className="report-block" aria-labelledby="report-monthly-title">
      <div className="report-block-heading">
        <div><h2 id="report-monthly-title">Evolución mensual</h2><p>Oportunidades por fecha de creación; resultados por fecha estimada de cierre. Pulsa una cifra para ver el listado.</p></div>
        <div className="report-controls no-print">
          <label className="filter-select"><span>Año</span><select value={String(year)} onChange={(event) => { setYear(Number(event.target.value)); setSelectedMonth('all'); }} aria-label="Año de la evolución mensual">{years.map((item) => <option key={item} value={String(item)}>{item}</option>)}</select></label>
          <label className="filter-select"><span>Mes</span><select value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)} aria-label="Mes de la evolución mensual"><option value="all">Todos los meses</option>{months.map((month) => <option key={month.period} value={month.period}>{month.label}</option>)}</select></label>
        </div>
      </div>
      {aggregates.status === 'loading' && !aggregates.data && <p className="empty-state">Cargando…</p>}
      {aggregates.status === 'error' && <p className="empty-state">{aggregates.message}</p>}
      {aggregates.data && <div className="report-table-wrap">
        <table className="report-table report-monthly-table">
          <caption className="sr-only">Indicadores por mes de {year}</caption>
          <thead><tr><th scope="col">Mes</th><th scope="col">Iniciativas trabajadas</th><th scope="col">Oportunidades generadas</th>{TYPE_COLUMNS.map(([, label]) => <th scope="col" key={label}>{label}</th>)}{reportOutcomeColumns.map(([, label]) => <th scope="col" key={label}>{label}</th>)}<th scope="col">Pipeline abierto generada</th></tr></thead>
          <tbody>
            {shownMonths.map((month) => {
              const range = monthFilterRange(month.period);
              return <tr key={month.period}>
                <th scope="row">{month.label}</th>
                <td><CellLink value={month.initiativesWorked} label={`Iniciativas trabajadas en ${month.label}`} onClick={month.initiativesWorked && month.initiativesWorkedIds?.length ? () => navigateTo('initiatives', { initiativeFilters: { recordIds: month.initiativesWorkedIds } }) : null} /></td>
                <td><div className="report-bar-cell"><CellLink value={month.opportunities.total} label={`Oportunidades generadas en ${month.label}`} onClick={pipeline({ createdFrom: range.from, createdTo: range.to })} /><span className="report-inline-bar" aria-hidden="true"><i style={{ width: `${(month.opportunities.total / maxMonthTotal) * 100}%` }} /></span></div></td>
                {TYPE_COLUMNS.map(([id, label]) => <td key={id}><CellLink value={month.opportunities.byType[id]} label={`Oportunidades ${label} generadas en ${month.label}`} onClick={pipeline({ createdFrom: range.from, createdTo: range.to, opportunityType: typeFilterValue(id) })} /></td>)}
                {reportOutcomeColumns.map(([outcome, label]) => <td key={outcome}><CellLink value={month[outcome].count} label={`${label} en ${month.label}`} onClick={pipeline({ outcome, resolutionFrom: range.from, resolutionTo: range.to })} />{month[outcome].count > 0 && <small className="report-cell-amount">{formatCurrency(month[outcome].amount)}</small>}</td>)}
                <td><CellLink value={formatCurrency(month.pipelineQeGenerated)} label={`Pipeline abierto generada en ${month.label}`} onClick={pipeline({ createdFrom: range.from, createdTo: range.to })} /></td>
              </tr>;
            })}
          </tbody>
          {selectedMonth === 'all' && totals && <tfoot><tr>
            <th scope="row">Total {year}</th>
            <td><CellLink value={totals.initiativesWorked} label={`Iniciativas trabajadas en ${year}`} onClick={totals.initiativesWorked && totals.initiativesWorkedIds?.length ? () => navigateTo('initiatives', { initiativeFilters: { recordIds: totals.initiativesWorkedIds } }) : null} /></td>
            <td><CellLink value={totals.opportunities.total} label={`Oportunidades generadas en ${year}`} onClick={pipeline({ createdFrom: `${year}-01-01`, createdTo: `${year}-12-31` })} /></td>
            {TYPE_COLUMNS.map(([id, label]) => <td key={id}><CellLink value={totals.opportunities.byType[id]} label={`Oportunidades ${label} generadas en ${year}`} onClick={pipeline({ createdFrom: `${year}-01-01`, createdTo: `${year}-12-31`, opportunityType: typeFilterValue(id) })} /></td>)}
            {reportOutcomeColumns.map(([outcome, label]) => <td key={outcome}><CellLink value={totals[outcome].count} label={`${label} en ${year}`} onClick={pipeline({ outcome, resolutionFrom: `${year}-01-01`, resolutionTo: `${year}-12-31` })} /></td>)}
            <td><CellLink value={formatCurrency(totals.pipelineQeGenerated)} label={`Pipeline abierto generada en ${year}`} onClick={pipeline({ createdFrom: `${year}-01-01`, createdTo: `${year}-12-31` })} /></td>
          </tr></tfoot>}
        </table>
      </div>}
    </section>}

    {tab === 'monthlyReport' && <section className="report-block" aria-labelledby="report-snapshot-title">
      <div className="report-block-heading no-print">
        <div><h2 id="report-snapshot-title">Informe mensual</h2><p>El día 1 de cada mes se guarda el informe completo del mes anterior y ya no cambia.</p></div>
        <div className="report-controls">
          <label className="filter-select"><span>Periodo</span><select value={period} onChange={(event) => setPeriod(event.target.value)} aria-label="Periodo del informe mensual"><option value={LIVE_PERIOD}>Mes en curso (en vivo)</option>{snapshots.map((item) => <option key={item.period} value={item.period}>{item.label}</option>)}</select></label>
        </div>
      </div>
      {report.status === 'loading' && <p className="empty-state no-print">Cargando informe…</p>}
      {report.status === 'error' && <p className="empty-state no-print">{report.message}</p>}
      {report.status === 'ready' && <ReportErrorBoundary key={period} message="No se pudo mostrar este informe mensual. Prueba con otro periodo."><MonthlyReportView entry={report.entry} onNavigate={navigateTo} /></ReportErrorBoundary>}
    </section>}

    {tab === 'initiatives' && <InitiativesReport initiatives={initiatives} onNavigate={navigateTo} />}
    {tab === 'opportunities' && <OpportunitiesReport opportunities={opportunities} onNavigate={navigateTo} />}
    {tab === 'agreements' && <AgreementsReport agreements={agreements} clients={clients} onNavigate={navigateTo} />}
    {tab === 'services' && <ServicesReport services={services} opportunities={opportunities} onUnauthorized={onUnauthorized} />}
    {tab === 'people' && <PeopleReport onUnauthorized={onUnauthorized} onNavigate={navigateTo} />}
    {tab === 'training' && <TrainingReport onUnauthorized={onUnauthorized} onNavigate={navigateTo} />}
    {tab === 'projects' && <ProjectsReport onUnauthorized={onUnauthorized} onNavigate={navigateTo} currentYear={currentYear} />}
  </div></ReportErrorBoundary></TabStrip>;
}
