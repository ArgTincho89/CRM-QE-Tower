import { Fragment, useId, useMemo, useState } from 'react';
import { listArchivedOpportunities, listOperationRecords } from './api.js';
import { toLocalIsoDate } from './calendar.js';
import { EMPTY_LABEL, filterDeliveryProjectsByPeriod, summarizeAgreementReport, summarizeInitiativeReport, summarizeOpportunityReport, summarizePeopleReport, summarizeProjectReport, summarizeServicesReport } from './categoryReports.js';
import { INITIATIVE_STATUS_FILTERS } from './initiatives.js';
import { initiativeStages } from './data.js';
import { formatCurrency } from './money.js';
import { ALL_YEARS, availableYears } from './pipelineMetrics.js';
import { savePeopleTab, saveProjectTab, saveTrainingTab } from './preferences.js';
import { ExportMenu, TabStrip, formatNumber, useCollection } from './OperationsUi.jsx';
import { useNotice } from './NoticeContext.jsx';
import { PDF_MIME, XLSX_MIME, buildPdf, buildXlsx, downloadFile } from './exportFiles.js';
import { exportTimestamp, reportExportFilename, reportExportPdfDocument, reportExportSheets } from './reportExport.js';
import { planProgressTone } from './training.js';
import {
  ALL_FILTER, DEFAULT_TRAINING_REPORT_TAB, RENEWAL_HORIZON_DAYS, TRAINING_REPORT_TABS,
  buildTrainingReportExport, filterTrainingReportRows, summarizeTrainingReportTab, trainingDetailColumns, trainingReportFilterOptions, trainingRowsOfTab, trainingYearHeaders,
} from './trainingReport.js';
import { opportunityOutcomes } from './data.js';
import { MISSING_OPPORTUNITY_TYPE_FILTER } from './pipelineFilters.js';

/** Category tabs of "Informes": read-only summaries computed in the browser from existing data. */

/** Clickable figure: `items` are `[label, value, detail?, onClick?]`. */
function Figures({ items }) {
  return <div className="report-figures">{items.map(([label, value, detail, onClick]) => {
    const content = <><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</>;
    return onClick
      ? <button type="button" className="report-figure-button" key={label} onClick={onClick} aria-label={`${label}: ${value}${detail ? `. ${detail}` : ''}. Ver el detalle`}>{content}</button>
      : <div key={label}>{content}</div>;
  })}</div>;
}

/** Horizontal bars of `[{ label, count }]`; `onRowClick`, when supplied, makes every row a button. */
function CountBars({ title, rows, empty = 'Sin datos.', onRowClick }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return <div className="panel-card">
    <h3>{title}</h3>
    {rows.length === 0
      ? <p className="report-empty">{empty}</p>
      : <div className="bar-chart bar-chart-wide">{rows.map((row) => {
        const content = <><span>{row.label}</span><div className="bar-track" aria-hidden="true"><i style={{ width: `${row.count === 0 ? 0 : Math.max(5, (row.count / max) * 100)}%` }} /></div><strong>{row.count}</strong></>;
        return onRowClick
          ? <button type="button" className="bar-row report-bar-row" key={row.label} onClick={() => onRowClick(row)} aria-label={`${title}: ${row.label}, ${row.count}. Ver el detalle`}>{content}</button>
          : <div className="bar-row" key={row.label}>{content}</div>;
      })}</div>}
  </div>;
}

/** `onRowClick` turns the first cell of each row into an accessible link to the underlying list. */
function Table({ caption, headers, rows, empty = 'Sin registros.', onRowClick }) {
  return <div className="report-table-wrap">
    <table className="report-table">
      <caption>{caption}</caption>
      <thead><tr>{headers.map((header) => <th key={header} scope="col">{header}</th>)}</tr></thead>
      <tbody>
        {rows.map((row, index) => <tr key={index}>{row.map((cell, cellIndex) => (
          onRowClick && cellIndex === 0
            ? <td key={cellIndex}><button type="button" className="report-cell-link" onClick={() => onRowClick(row)} aria-label={`${caption}: ${cell ?? ''}. Ver el detalle`}>{cell}</button></td>
            : <td key={cellIndex}>{cell}</td>
        ))}</tr>)}
        {rows.length === 0 && <tr><td colSpan={headers.length} className="report-empty">{empty}</td></tr>}
      </tbody>
    </table>
  </div>;
}

function ReportBlock({ id, title, description, controls, children }) {
  return <section className="report-block" aria-labelledby={id}>
    <div className="report-block-heading"><div><h2 id={id}>{title}</h2>{description && <p>{description}</p>}</div>{controls && <div className="report-controls no-print">{controls}</div>}</div>
    {children}
  </section>;
}

/** Builds a navigation action; `prepare` persists the destination tab before leaving the report. */
function openPage(onNavigate, pageId, options = {}, prepare = null) {
  if (!onNavigate) return null;
  return () => {
    prepare?.();
    onNavigate(pageId, options);
  };
}

/** Loading / error state of the collections a report needs; null when every one is ready. */
function loadState(collections) {
  const failed = collections.find((item) => item.error);
  if (failed) return <p className="empty-state">{failed.error}</p>;
  if (collections.some((item) => item.loading)) return <p className="empty-state" role="status">Cargando…</p>;
  return null;
}

const hours = (value) => formatNumber(value, { suffix: ' h' }) || '0 h';
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

export function InitiativesReport({ initiatives, onNavigate }) {
  const summary = useMemo(() => summarizeInitiativeReport(initiatives), [initiatives]);
  const openInitiatives = (filters = {}) => openPage(onNavigate, 'initiatives', Object.keys(filters).length ? { initiativeFilters: filters } : {});
  const byStatus = (label) => {
    const option = INITIATIVE_STATUS_FILTERS.find((item) => item.label === label);
    return openInitiatives({ statusFilter: option?.id || 'all', lifecycle: 'active' });
  };
  const stageId = (label) => initiativeStages.find((item) => item.label === label)?.id || '';
  return <ReportBlock id="report-initiatives-title" title="Iniciativas" description="Iniciativas no archivadas. Categoría, prioridad y estado operativo cuentan solo las activas (sin completadas).">
    <Figures items={[['Iniciativas', summary.total, '', openInitiatives()], ['Activas', summary.active, '', openInitiatives({ lifecycle: 'active' })], ['Completadas', summary.completed, '', openInitiatives({ lifecycle: 'completed' })]]} />
    <div className="report-columns-2">
      <CountBars title="Por etapa" rows={summary.byStage} onRowClick={(row) => openInitiatives({ stage: stageId(row.label) || row.label })} />
      <CountBars title="Por prioridad" rows={summary.byPriority} onRowClick={(row) => openInitiatives({ priority: row.label, lifecycle: 'active' })} />
      <CountBars title="Por categoría" rows={summary.byCategory} onRowClick={(row) => openInitiatives({ category: row.label, lifecycle: 'active' })} />
      <CountBars title="Por estado operativo" rows={summary.byStatus} onRowClick={(row) => byStatus(row.label)} />
    </div>
  </ReportBlock>;
}

export function OpportunitiesReport({ opportunities = [], onNavigate }) {
  const summary = useMemo(() => summarizeOpportunityReport(opportunities), [opportunities]);
  const outcomes = summary.outcomes;
  const open = (filters = {}) => openPage(onNavigate, 'pipeline', { filters });
  const closed = opportunityOutcomes.map((item) => [item.label, outcomes[item.id], '', open({ outcome: item.id })]);
  return <ReportBlock id="report-opportunities-title" title="Oportunidades" description="Oportunidades no archivadas, con estado de resultado e importe registrado.">
    <Figures items={[
      ['Oportunidades activas', outcomes.open, 'Sin resultado registrado', open({ outcome: 'open' })],
      ...closed,
      ['Pipeline QE abierto', formatCurrency(summary.pipelineQe), '', open({ outcome: 'open' })],
    ]} />
    <CountBars title="Oportunidades por tipo" rows={summary.byType} onRowClick={(row) => open({ opportunityType: row.id === 'none' ? MISSING_OPPORTUNITY_TYPE_FILTER : row.id })} />
  </ReportBlock>;
}

export function ServicesReport({ services = [], opportunities = [], onUnauthorized }) {
  const archivedOpportunities = useCollection(async () => ({ records: (await listArchivedOpportunities()).opportunities || [] }), { onUnauthorized });
  const portfolio = useCollection(() => listOperationRecords('projects'), { onUnauthorized });
  const deliveryProjects = useCollection(() => listOperationRecords('delivery-projects'), { onUnauthorized });
  const [origin, setOrigin] = useState('all');
  const allOpportunities = useMemo(() => [...opportunities, ...archivedOpportunities.records], [opportunities, archivedOpportunities.records]);
  const summary = useMemo(() => summarizeServicesReport(services, allOpportunities, portfolio.records, deliveryProjects.records, origin), [services, allOpportunities, portfolio.records, deliveryProjects.records, origin]);
  const state = loadState([archivedOpportunities, portfolio, deliveryProjects]);
  const originLabel = { all: 'Todos', opportunities: 'Oportunidades', projects: 'Proyectos' }[origin];
  return <ReportBlock id="report-services-title" title="Servicios" description="Vínculos persistidos con oportunidades y proyectos (cartera NAQ y proyectos de delivery). Se incluyen todos los ejercicios y los vínculos históricos, también con servicios inactivos." controls={<label className="filter-select"><span>Origen</span><select value={origin} onChange={(event) => setOrigin(event.target.value)} aria-label="Filtrar vínculos de servicios por origen"><option value="all">Todos</option><option value="opportunities">Oportunidades</option><option value="projects">Proyectos</option></select></label>}>
    {state || <>
      <Figures items={[[`Servicios · ${originLabel}`, summary.services], [`Servicios vinculados · ${originLabel}`, summary.linkedServices], [`Vínculos · ${originLabel}`, summary.totalLinks]]} />
      <Table caption={`Vínculos de servicios · ${originLabel}`} headers={['Servicio', 'Ejercicio', 'Oportunidades', 'Proyectos', 'Total vínculos']}
        rows={summary.rows.map((row) => [row.name, row.year ?? '—', row.opportunities, row.projects, row.total])} empty="No hay servicios en el catálogo." />
    </>}
  </ReportBlock>;
}

export function AgreementsReport({ agreements, clients, onNavigate }) {
  const today = toLocalIsoDate(new Date());
  const summary = useMemo(() => summarizeAgreementReport(agreements, clients, today), [agreements, clients, today]);
  const openAgreements = (query = '', filters = null) => openPage(onNavigate, 'agreements', { ...(query ? { query } : {}), ...(filters ? { agreementFilters: filters } : {}) });
  return <ReportBlock id="report-agreements-title" title="Acuerdos Marco" description="Acuerdos marco activos, su reparto por cliente y los que vencen pronto.">
    <Figures items={[['Activos', summary.active, '', openAgreements('', { status: 'active' })], ['Importe activo', formatCurrency(summary.amount), '', openAgreements('', { status: 'active' })], [`Vencen en ${summary.horizonDays} días`, summary.upcoming.length, '', openAgreements('', { status: 'active', endingSoon: true, today, horizonEnd: addDays(today, summary.horizonDays) })], ['Activos ya vencidos', summary.expired, 'Fin de vigencia pasada', openAgreements('', { status: 'active', expired: true, today })]]} />
    <Table caption="Por cliente" headers={['Cliente', 'Acuerdos', 'Importe']} rows={summary.byClient.map((item) => [item.client, item.count, formatCurrency(item.amount)])} onRowClick={(row) => openAgreements('', { clientName: row[0] })} />
    <Table caption={`Próximos fines de vigencia (${summary.horizonDays} días)`} headers={['ID', 'Acuerdo', 'Cliente', 'Fin de vigencia', 'Días', 'Importe']}
      rows={summary.upcoming.map((item) => [item.id, item.title, item.client, item.endDate, item.daysLeft, formatCurrency(item.amount)])} empty="Ningún acuerdo activo vence en ese plazo." onRowClick={(row) => openAgreements(row[0])} />
  </ReportBlock>;
}

export function PeopleReport({ onUnauthorized, onNavigate }) {
  const talents = useCollection(() => listOperationRecords('talents'), { onUnauthorized });
  const assignments = useCollection(() => listOperationRecords('assignments'), { onUnauthorized });
  const today = toLocalIsoDate(new Date());
  const summary = useMemo(() => summarizePeopleReport(talents.records, assignments.records, today), [talents.records, assignments.records, today]);
  const state = loadState([talents, assignments]);
  const openPeople = (tab, filter = {}) => openPage(onNavigate, 'talents', { peopleFilter: { tab, filter } }, () => savePeopleTab(tab));
  return <ReportBlock id="report-people-title" title="Personas" description="Talentos por Tower principal y perfil, disponibilidad de hoy y asignaciones que terminan pronto.">
    {state || <>
      <Figures items={[['Talentos', summary.total, '', openPeople('talentList')], ['Con disponibilidad', summary.available, 'Al menos 1 % libre hoy', openPeople('talentList', { availableOnly: true })], [`Asignaciones que terminan en ${summary.horizonDays} días`, summary.endingSoon.length, '', openPeople('assignments', { recordIds: summary.endingSoon.map((item) => item.id) })]]} />
      <div className="report-columns-2">
        <CountBars title="Por tower principal" rows={summary.byTower} onRowClick={(row) => openPeople('talentList', { tower: row.label === EMPTY_LABEL ? 'none' : row.label })} />
        <CountBars title="Por perfil" rows={summary.byProfile} onRowClick={(row) => openPeople('talentList', { profile: row.label === EMPTY_LABEL ? 'none' : row.label })} />
        <CountBars title="Disponibilidad hoy" rows={summary.availability} onRowClick={(row) => openPeople('talentList', { availability: row.id })} />
      </div>
      <Table caption={`Asignaciones que terminan en los próximos ${summary.horizonDays} días`} headers={['Talento', 'Proyecto', '% asignación', 'Fecha fin', 'Días']}
        rows={summary.endingSoon.map((item) => [item.talentName, item.project, formatNumber(item.percentage, { suffix: ' %' }), item.endDate, item.daysLeft])} empty="Ninguna asignación termina en ese plazo." onRowClick={(row) => openPeople('assignments', { recordIds: summary.endingSoon.filter((item) => item.talentName === row[0] && item.project === row[1] && item.endDate === row[3]).map((item) => item.id) })} />
    </>}
  </ReportBlock>;
}

/** Formats a plan "Avance" with the same colours as Personas > Formación > Plan de formación. */
function ProgressValue({ value }) {
  return <span className={`plan-progress plan-progress-${planProgressTone(value)}`}>{formatNumber(value, { suffix: ' %' }) || '—'}</span>;
}

const NO_TRAINING_FILTERS = { year: ALL_FILTER, kind: ALL_FILTER, talentId: ALL_FILTER, course: ALL_FILTER, status: ALL_FILTER, origin: ALL_FILTER };

const TRAINING_TAB_TEXT = {
  certifications: {
    noun: 'certificaciones', courseLabel: 'Certificación', allCourses: 'Todas las certificaciones', byCourse: 'Por certificación',
    empty: 'No hay certificaciones registradas ni en el plan de formación.',
    note: 'Certificaciones por talento (Personas > Formación) y certificaciones del catálogo incluidas en el plan de formación (entradas cuyo «Tipos» no es Formación). Si un talento tiene la misma certificación en ambos orígenes se muestra una sola fila con los dos orígenes.',
  },
  courses: {
    noun: 'cursos', courseLabel: 'Curso', allCourses: 'Todos los cursos', byCourse: 'Por curso',
    empty: 'No hay cursos en el plan de formación.',
    note: 'Cursos internos y no oficiales del plan de formación: entradas del catálogo con «Tipos» = Formación y cursos escritos fuera del catálogo.',
  },
  all: {
    noun: 'certificaciones y cursos', courseLabel: 'Curso/Certificado', allCourses: 'Todos', byCourse: 'Por curso/certificado',
    empty: 'No hay certificaciones ni cursos registrados.',
    note: 'Las filas de las pestañas Certificaciones y Cursos juntas, diferenciadas por la columna «Tipo».',
  },
};

const DATE_KEYS = new Set(['startDate', 'plannedEndDate', 'actualEndDate', 'obtainedDate', 'renewalDate']);

/** On-screen cell of a detail column (see trainingDetailColumns). */
function TrainingDetailCell({ row, column }) {
  if (column.key === 'progress') return <td><ProgressValue value={row.progress} /></td>;
  if (column.key === 'estimatedHours' || column.key === 'dedicatedHours') return <td>{hours(row[column.key])}</td>;
  if (column.key === 'status') return <td>{row.status || EMPTY_LABEL}</td>;
  return <td className={DATE_KEYS.has(column.key) ? undefined : 'ops-wrap'}>{row[column.key] || '—'}</td>;
}

/** One tab of Informes > Formación: figures, filters, export and the expandable per-year table. */
function TrainingPlanReport({ tab, plan, certifications, openPlan, openCertifications }) {
  const notify = useNotice();
  const baseId = useId();
  const today = toLocalIsoDate(new Date());
  const tabRows = useMemo(() => trainingRowsOfTab(plan, tab, { certifications, today }), [plan, certifications, tab, today]);
  const options = useMemo(() => trainingReportFilterOptions(tabRows, tab), [tabRows, tab]);
  const [filters, setFilters] = useState(NO_TRAINING_FILTERS);
  const [expanded, setExpanded] = useState(() => new Set());
  const rows = useMemo(() => filterTrainingReportRows(tabRows, filters), [tabRows, filters]);
  const summary = useMemo(() => summarizeTrainingReportTab(rows, { tab, today }), [rows, tab, today]);
  const isCourses = tab === 'courses';
  const copy = TRAINING_TAB_TEXT[tab] || TRAINING_TAB_TEXT.certifications;
  const yearHeaders = trainingYearHeaders(tab);
  const columns = trainingDetailColumns(tab);
  const setFilter = (key) => (event) => setFilters((current) => ({ ...current, [key]: event.target.value }));
  const toggleYear = (key) => setExpanded((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const exportReport = (format) => {
    try {
      const report = buildTrainingReportExport({
        tab, summary, totalCount: tabRows.length, filters, generatedAt: exportTimestamp(),
        filterLabels: { talent: options.people.find((option) => option.value === filters.talentId)?.label },
      });
      if (format === 'pdf') downloadFile(buildPdf(reportExportPdfDocument(report)), reportExportFilename(report.fileTitle, today, 'pdf'), PDF_MIME);
      else downloadFile(buildXlsx(reportExportSheets(report)), reportExportFilename(report.fileTitle, today, 'xlsx'), XLSX_MIME);
    } catch {
      notify?.('No se pudo generar el archivo de exportación.', 'error');
    }
  };
  const select = (key, label, list, allLabel) => <label className="filter-select ops-filter-select"><span>{label}</span><select value={filters[key]} onChange={setFilter(key)} aria-label={`${label} del informe de ${copy.noun}`}>
    <option value={ALL_FILTER}>{allLabel}</option>
    {list.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select></label>;
  const hasFilters = Object.keys(NO_TRAINING_FILTERS).some((key) => filters[key] !== ALL_FILTER);
  const shown = summary.total === tabRows.length ? summary.total : `${summary.total} de ${tabRows.length}`;
  const figures = isCourses
    ? [['Filas del plan', shown, '', openPlan()], ['Personas', summary.people], ['Completadas', summary.completed], ['Horas estimadas', hours(summary.estimatedHours)], ['Horas dedicadas', hours(summary.dedicatedHours)]]
    : [
      ['Filas', shown, '', tab === 'all' ? null : openCertifications()],
      ...(tab === 'all' ? [['Certificaciones', summary.certifications], ['Cursos', summary.courses]] : []),
      ['Personas', summary.people],
      ['Obtenidas/completadas', summary.completed],
      ['En curso/pendientes', summary.inProgress],
      ['Caducadas', summary.expired],
      ['Renovación próxima', summary.renewalDue, `≤ ${RENEWAL_HORIZON_DAYS} días o vencida`],
      ['Horas estimadas', hours(summary.estimatedHours)],
      ['Horas dedicadas', hours(summary.dedicatedHours)],
    ];
  return <>
    <p className="report-note">{copy.note}</p>
    <div className="ops-filters report-training-filters" role="group" aria-label={`Filtros del informe de ${copy.noun}`}>
      {select('year', 'Año', options.years, 'Todos los años')}
      {tab === 'all' && select('kind', 'Tipo', options.kinds, 'Todos los tipos')}
      {select('talentId', 'Persona', options.people, 'Todas las personas')}
      {select('course', copy.courseLabel, options.courses, copy.allCourses)}
      {select('status', 'Estado', options.statuses, 'Todos los estados')}
      {!isCourses && select('origin', 'Origen', options.origins, 'Todos los orígenes')}
      {hasFilters && <button type="button" className="button button-secondary" onClick={() => setFilters(NO_TRAINING_FILTERS)}>Limpiar filtros</button>}
      <ExportMenu disabled={rows.length === 0} options={[{ id: 'xlsx', label: 'Excel', onSelect: () => exportReport('xlsx') }, { id: 'pdf', label: 'PDF', onSelect: () => exportReport('pdf') }]} />
    </div>
    <Figures items={figures} />
    <div className="report-columns-2">
      <CountBars title="Por estado" rows={summary.byStatus} onRowClick={isCourses ? (row) => openPlan({ year: ALL_YEARS, status: row.label === EMPTY_LABEL ? 'none' : row.label })() : undefined} />
      <CountBars title={copy.byCourse} rows={summary.byCourse} empty={copy.empty} />
    </div>
    <div className="report-table-wrap">
      <table className="report-table report-year-table">
        <caption>Por año <span className="report-caption-hint">· pulsa un año para ver su detalle</span></caption>
        <thead><tr>{yearHeaders.map((header) => <th key={header} scope="col">{header}</th>)}</tr></thead>
        <tbody>
          {summary.byYear.map((year) => {
            const open = expanded.has(year.key);
            const detailId = `${baseId}-year-${year.key}`;
            return <Fragment key={year.key}>
              <tr className={open ? 'report-year-row expanded' : 'report-year-row'}>
                <th scope="row"><button type="button" className="report-expand-button" aria-expanded={open} aria-controls={detailId} onClick={() => toggleYear(year.key)} aria-label={`${year.label}: ${year.rows} filas. ${open ? 'Ocultar' : 'Ver'} el detalle`}>
                  <span className="report-expand-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>{year.label}
                </button></th>
                <td>{year.rows}</td><td>{year.people}</td><td>{year.completed}</td><td>{hours(year.estimatedHours)}</td><td>{hours(year.dedicatedHours)}</td>
              </tr>
              <tr id={detailId} className="report-detail-row" hidden={!open}>
                <td colSpan={yearHeaders.length}>
                  {open && <table className="report-table report-detail-table">
                    <caption className="sr-only">Detalle de {year.label}</caption>
                    <thead><tr>{columns.map((column) => <th key={column.key} scope="col">{column.header}</th>)}</tr></thead>
                    <tbody>{year.records.map((row) => <tr key={`${row.kind}-${row.origin}-${row.id}`}>
                      {columns.map((column) => <TrainingDetailCell key={column.key} row={row} column={column} />)}
                    </tr>)}</tbody>
                  </table>}
                </td>
              </tr>
            </Fragment>;
          })}
          {summary.byYear.length === 0 && <tr><td colSpan={yearHeaders.length} className="report-empty">{tabRows.length === 0 ? copy.empty : 'Ninguna fila coincide con los filtros.'}</td></tr>}
        </tbody>
      </table>
    </div>
  </>;
}

export function TrainingReport({ onUnauthorized, onNavigate }) {
  const plan = useCollection(() => listOperationRecords('training-plan'), { onUnauthorized });
  const certifications = useCollection(() => listOperationRecords('talent-certifications'), { onUnauthorized });
  const [tab, setTab] = useState(DEFAULT_TRAINING_REPORT_TAB);
  const state = loadState([plan, certifications]);
  const openPlan = (filter = { year: ALL_YEARS }) => openPage(onNavigate, 'talents', { peopleFilter: { tab: 'training', trainingTab: 'trainingPlan', filter } }, () => {
    savePeopleTab('training');
    saveTrainingTab('trainingPlan');
  });
  const openCertifications = () => openPage(onNavigate, 'talents', { peopleFilter: { tab: 'training', trainingTab: 'talentCertifications', filter: {} } }, () => {
    savePeopleTab('training');
    saveTrainingTab('talentCertifications');
  });
  return <ReportBlock id="report-training-title" title="Formación" description="Tres pestañas: Certificaciones (certificaciones por talento y certificaciones del plan de formación), Cursos (cursos internos del plan) y Certificaciones y cursos (ambas juntas). Año = el de obtención de la certificación; en el plan, la fecha de inicio, o la de fin prevista o real si falta.">
    <TabStrip tabs={TRAINING_REPORT_TABS} active={tab} onSelect={setTab} label="Informe de formación" className="report-subtabs">
      {state || <TrainingPlanReport key={tab} tab={tab} plan={plan.records} certifications={certifications.records} openPlan={openPlan} openCertifications={openCertifications} />}
    </TabStrip>
  </ReportBlock>;
}

const MONTHS = Array.from({ length: 12 }, (_, index) => {
  const formatter = new Intl.DateTimeFormat('es-ES', { month: 'long', timeZone: 'UTC' });
  const label = formatter.format(new Date(Date.UTC(2024, index, 1)));
  return { value: String(index + 1).padStart(2, '0'), label: label.charAt(0).toUpperCase() + label.slice(1) };
});

export function ProjectsReport({ onUnauthorized, onNavigate, currentYear = new Date().getFullYear() }) {
  const delivery = useCollection(() => listOperationRecords('delivery-projects'), { onUnauthorized });
  // Start with all years so records without a usable date remain visible until a period is chosen.
  const [year, setYear] = useState(ALL_YEARS);
  const [month, setMonth] = useState('all');
  const years = useMemo(() => {
    const startDateRecords = delivery.records.map((item) => ({ createdAt: item.startDate }));
    return availableYears([startDateRecords], currentYear, year);
  }, [delivery.records, currentYear, year]);
  const deliveryRecords = useMemo(() => filterDeliveryProjectsByPeriod(delivery.records, year, month), [delivery.records, year, month]);
  const summary = useMemo(() => summarizeProjectReport(deliveryRecords), [deliveryRecords]);
  const state = loadState([delivery]);
  const openProjects = (tab, filter = {}) => openPage(onNavigate, 'projects', { projectFilter: { tab, filter } }, () => saveProjectTab(tab));
  const controls = <>
    <label className="filter-select"><span>Año</span><select value={String(year)} onChange={(event) => { const next = event.target.value === ALL_YEARS ? ALL_YEARS : Number(event.target.value); setYear(next); if (next === ALL_YEARS) setMonth('all'); }} aria-label="Año de inicio de los proyectos"><option value={ALL_YEARS}>Todos los años</option>{years.map((item) => <option key={item} value={String(item)}>{item}</option>)}</select></label>
    <label className="filter-select"><span>Mes</span><select value={month} disabled={year === ALL_YEARS} onChange={(event) => setMonth(event.target.value)} aria-label="Mes de inicio de los proyectos"><option value="all">Todos los meses</option>{MONTHS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
  </>;
  return <ReportBlock id="report-projects-title" title="Proyectos" description="Proyectos de delivery por estado, filtrados por fecha de inicio. Sin fecha de inicio solo se incluyen al seleccionar todos los años." controls={controls}>
    {state || <>
      <Figures items={[['Proyectos', summary.projects, '', openProjects('deliveryProjects')], ['Proyectos abiertos', summary.openProjects, 'Sin cerrar', openProjects('deliveryProjects', { status: 'open' })]]} />
      <div className="report-columns-2">
        <CountBars title="Proyectos por estado" rows={summary.byProjectStatus} onRowClick={(row) => openProjects('deliveryProjects', { status: row.label === EMPTY_LABEL ? 'none' : row.label })} />
      </div>
    </>}
  </ReportBlock>;
}
