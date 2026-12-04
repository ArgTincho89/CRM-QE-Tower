/**
 * Informes > Formación: the training plan split into two tabs, each with the same summary,
 * filters, per-year table (expandable to its rows) and export.
 * - "Formación": plan rows of catalog certifications, i.e. catalog entries whose "Tipos" is not
 *   a training course ("Certificación oficial" and the other non-course entries, the same split
 *   the plan's course select makes: "Formaciones" vs "Certificaciones y otros").
 * - "Cursos": internal / non-official courses: catalog entries whose "Tipos" is "Formación"
 *   (e.g. "Formación-CTTI-Modelo de Qualitat", provider "Interno") and free-text courses written
 *   outside the catalog (an official certification always comes from the catalog).
 * Pure: it only takes plan records (as returned by /api/training-plan) and returns plain data.
 */
import { EMPTY_LABEL, countBy, planRowYear } from './categoryReports.js';
import { PLAN_STATUS_DEFAULTS } from './people.js';
import { isTrainingCourse } from './training.js';

export const TRAINING_REPORT_TABS = [
  { id: 'certifications', label: 'Formación' },
  { id: 'courses', label: 'Cursos' },
];
export const DEFAULT_TRAINING_REPORT_TAB = TRAINING_REPORT_TABS[0].id;
export const ALL_FILTER = 'all';
export const NO_VALUE_FILTER = 'none';
export const NO_DATE_LABEL = 'Sin fecha';
const COMPLETED_STATUS = 'completada';

const round2 = (value) => Math.round(value * 100) / 100;
const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};
const text = (value) => String(value ?? '').trim();
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base' });

/** Course name of a plan row: the catalog name, else the free-text one. */
export function planCourseName(row) {
  return text(row?.courseLabel) || text(row?.catalogCourseName) || text(row?.courseName);
}

/** True when the plan row is an internal / non-official course (see the module comment). */
export function isInternalCoursePlanRow(row) {
  if (!row) return false;
  if (!row.courseId) return true;
  return isTrainingCourse({ types: row.catalogCourseTypes });
}

/** Plan rows of a report tab ('certifications' or 'courses'). */
export function trainingRowsOfTab(plan = [], tab = DEFAULT_TRAINING_REPORT_TAB) {
  const rows = (plan || []).filter(Boolean);
  return tab === 'courses' ? rows.filter(isInternalCoursePlanRow) : rows.filter((row) => !isInternalCoursePlanRow(row));
}

const isCompleted = (row) => text(row?.status).toLowerCase() === COMPLETED_STATUS;
const yearKeyOf = (row) => {
  const year = planRowYear(row);
  return year === null ? NO_VALUE_FILTER : String(year);
};

/**
 * Options of the report filters for the rows of one tab: years (newest first, "Sin fecha" last),
 * people and courses by name, and statuses (defaults first, then any other, "Sin informar" last).
 */
export function trainingReportFilterOptions(rows = []) {
  const list = (rows || []).filter(Boolean);
  const years = [...new Set(list.map(yearKeyOf))]
    .sort((a, b) => (a === NO_VALUE_FILTER) - (b === NO_VALUE_FILTER) || Number(b) - Number(a))
    .map((value) => ({ value, label: value === NO_VALUE_FILTER ? NO_DATE_LABEL : value }));
  const people = new Map();
  for (const row of list) if (row.talentId && !people.has(row.talentId)) people.set(row.talentId, text(row.talentName) || row.talentId);
  const courses = [...new Set(list.map(planCourseName).filter(Boolean))].sort(byText);
  const statuses = countBy(list, (row) => row.status, { order: PLAN_STATUS_DEFAULTS, keepEmpty: false })
    .map((item) => ({ value: item.label === EMPTY_LABEL ? NO_VALUE_FILTER : item.label, label: item.label }));
  return {
    years,
    people: [...people].map(([value, label]) => ({ value, label })).sort((a, b) => byText(a.label, b.label)),
    courses: courses.map((value) => ({ value, label: value })),
    statuses,
  };
}

/** Rows matching every filter: `{ year, talentId, course, status }` ('all' / '' = no filter). */
export function filterTrainingReportRows(rows = [], filters = {}) {
  const active = (value) => value !== undefined && value !== null && value !== '' && value !== ALL_FILTER;
  return (rows || []).filter(Boolean).filter((row) => {
    if (active(filters.year) && yearKeyOf(row) !== String(filters.year)) return false;
    if (active(filters.talentId) && row.talentId !== filters.talentId) return false;
    if (active(filters.course) && planCourseName(row) !== filters.course) return false;
    if (active(filters.status)) {
      if (filters.status === NO_VALUE_FILTER ? text(row.status) : text(row.status) !== filters.status) return false;
    }
    return true;
  });
}

/** Detail of one plan row, as shown when a year is expanded and in the export. */
export function trainingDetailRow(row) {
  return {
    id: row.id,
    talentName: text(row.talentName),
    course: planCourseName(row),
    status: text(row.status),
    progress: row.progress === null || row.progress === undefined || row.progress === '' ? null : toNumber(row.progress),
    estimatedHours: toNumber(row.estimatedHours),
    dedicatedHours: toNumber(row.dedicatedHours),
    startDate: text(row.startDate),
    plannedEndDate: text(row.plannedEndDate),
    actualEndDate: text(row.actualEndDate),
  };
}

const detailOrder = (a, b) => byText(a.talentName, b.talentName) || byText(a.course, b.course) || a.startDate.localeCompare(b.startDate);

/**
 * Summary of the (filtered) rows of one tab: totals (rows, people, completed, hours), counts by
 * status and by course, and per year (newest first, "Sin fecha" last) the totals plus the detail
 * rows behind them, so a year can be expanded in place.
 */
export function summarizeTrainingReportTab(rows = []) {
  const list = (rows || []).filter(Boolean);
  const years = new Map();
  for (const row of list) {
    const key = yearKeyOf(row);
    const entry = years.get(key) || { key, label: key === NO_VALUE_FILTER ? NO_DATE_LABEL : key, rows: 0, people: new Set(), completed: 0, estimatedHours: 0, dedicatedHours: 0, records: [] };
    entry.rows += 1;
    if (row.talentId) entry.people.add(row.talentId);
    if (isCompleted(row)) entry.completed += 1;
    entry.estimatedHours = round2(entry.estimatedHours + toNumber(row.estimatedHours));
    entry.dedicatedHours = round2(entry.dedicatedHours + toNumber(row.dedicatedHours));
    entry.records.push(trainingDetailRow(row));
    years.set(key, entry);
  }
  const byYear = [...years.values()]
    .sort((a, b) => (a.key === NO_VALUE_FILTER) - (b.key === NO_VALUE_FILTER) || Number(b.key) - Number(a.key))
    .map((entry) => ({ ...entry, people: entry.people.size, records: entry.records.sort(detailOrder) }));
  return {
    total: list.length,
    people: new Set(list.map((row) => row.talentId).filter(Boolean)).size,
    completed: list.filter(isCompleted).length,
    estimatedHours: round2(list.reduce((sum, row) => sum + toNumber(row.estimatedHours), 0)),
    dedicatedHours: round2(list.reduce((sum, row) => sum + toNumber(row.dedicatedHours), 0)),
    byStatus: countBy(list, (row) => row.status, { order: PLAN_STATUS_DEFAULTS }),
    byCourse: countBy(list, planCourseName),
    byYear,
  };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const formatNumber = (value) => (value === null || value === undefined ? '' : Number(value).toLocaleString('es-ES', { maximumFractionDigits: 2 }));
export const TRAINING_YEAR_HEADERS = ['Año', 'Filas', 'Personas', 'Completadas', 'Horas estimadas', 'Horas dedicadas'];
export const TRAINING_DETAIL_HEADERS = ['Año', 'QA', 'Curso/Certificado', 'Estado', 'Avance (%)', 'Horas estimadas', 'Horas dedicadas', 'Fecha inicio', 'Fecha fin prevista', 'Fecha fin real'];

/**
 * Report export (see src/reportExport.js) of one tab: on-screen counters, the applied filters
 * (with their labels), the per-year table and every detail row grouped by year.
 */
export function buildTrainingReportExport({ tab = DEFAULT_TRAINING_REPORT_TAB, summary, totalCount = summary.total, filters = {}, filterLabels = {}, generatedAt = '' }) {
  const tabLabel = TRAINING_REPORT_TABS.find((item) => item.id === tab)?.label || 'Formación';
  const shown = summary.total === totalCount ? String(totalCount) : `${summary.total} de ${totalCount}`;
  const applied = [
    ['Año', filters.year && filters.year !== ALL_FILTER ? (filters.year === NO_VALUE_FILTER ? NO_DATE_LABEL : String(filters.year)) : ''],
    ['Persona', filters.talentId && filters.talentId !== ALL_FILTER ? (filterLabels.talent || filters.talentId) : ''],
    ['Curso/Certificado', filters.course && filters.course !== ALL_FILTER ? filters.course : ''],
    ['Estado', filters.status && filters.status !== ALL_FILTER ? (filters.status === NO_VALUE_FILTER ? EMPTY_LABEL : filters.status) : ''],
  ].filter(([, value]) => value);
  return {
    title: `Informe de formación · ${tabLabel}`,
    fileTitle: tab === 'courses' ? 'Formación cursos' : 'Formación certificaciones',
    generatedAt,
    counters: [
      ['Filas mostradas', shown],
      ['Personas', summary.people],
      ['Completadas', summary.completed],
      ['Horas estimadas', formatNumber(summary.estimatedHours)],
      ['Horas dedicadas', formatNumber(summary.dedicatedHours)],
    ],
    filters: applied,
    tables: [
      { heading: 'Por año', headers: TRAINING_YEAR_HEADERS, rows: summary.byYear.map((year) => [year.label, year.rows, year.people, year.completed, formatNumber(year.estimatedHours), formatNumber(year.dedicatedHours)]) },
      { heading: 'Detalle', headers: TRAINING_DETAIL_HEADERS, rows: summary.byYear.flatMap((year) => year.records.map((row) => [
        year.label, row.talentName, row.course, row.status, formatNumber(row.progress), formatNumber(row.estimatedHours), formatNumber(row.dedicatedHours), row.startDate, row.plannedEndDate, row.actualEndDate,
      ])) },
    ],
  };
}
