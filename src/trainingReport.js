/**
 * Informes > Formación: three tabs, each with the same summary, filters, per-year table
 * (expandable to its rows) and export.
 * - "Certificaciones": every talent certification (Personas > Formación > "Certificaciones por
 *   talento", /api/talent-certifications) plus the training plan rows of catalog certifications,
 *   i.e. catalog entries whose "Tipos" is not a training course ("Certificación oficial" and the
 *   other non-course entries, the same split the plan's course select makes: "Formaciones" vs
 *   "Certificaciones y otros"), so certifications still being worked on also appear.
 * - "Cursos": internal / non-official courses of the plan: catalog entries whose "Tipos" is
 *   "Formación" (e.g. "Formación-CTTI-Modelo de Qualitat", provider "Interno") and free-text
 *   courses written outside the catalog (an official certification always comes from the catalog).
 * - "Certificaciones y cursos": the rows of both tabs together, told apart by "Tipo".
 *
 * Dedupe rule (one row per talent + catalog certification): when a talent certification and one
 * or more plan certification rows share talent and catalog course, they become a single row with
 * origin "Certificación por talento y plan de formación". The talent certification gives the
 * status, the year and the obtained / renewal dates; the plan rows add their hours (summed) and
 * the progress and plan dates of the most recent one. When the talent certification has no year,
 * the plan year is used. Plan rows of internal courses are never merged.
 *
 * Year: plan rows use the start date, else the planned or actual end date; talent certifications
 * use "Año" (obtained_year), else the year of the obtained date, else of the completion date.
 * Status of a talent certification: the effective one ("Caducada" when an obtained certification
 * is past its catalog validity), as in Personas > Formación.
 *
 * Pure: it only takes the plan and certification records (as returned by the API) and returns
 * plain data.
 */
import { EMPTY_LABEL, countBy, planRowYear } from './categoryReports.js';
import { PLAN_STATUS_DEFAULTS } from './people.js';
import { CERTIFICATION_STATUSES, EXPIRED_CERTIFICATION_STATUS, effectiveCertificationStatus, isTrainingCourse } from './training.js';

export const TRAINING_REPORT_TABS = [
  { id: 'certifications', label: 'Certificaciones' },
  { id: 'courses', label: 'Cursos' },
  { id: 'all', label: 'Certificaciones y cursos' },
];
export const DEFAULT_TRAINING_REPORT_TAB = TRAINING_REPORT_TABS[0].id;
export const ALL_FILTER = 'all';
export const NO_VALUE_FILTER = 'none';
export const NO_DATE_LABEL = 'Sin fecha';
/** Renewals due within this many days (or already past) count as "Renovación próxima". */
export const RENEWAL_HORIZON_DAYS = 90;

export const ORIGINS = {
  talent: 'Certificación por talento',
  plan: 'Plan de formación',
  both: 'Certificación por talento y plan de formación',
};
export const KINDS = { certification: 'Certificación', course: 'Curso' };

const COMPLETED_STATUSES = new Set(['completada', 'obtenida']);
const IN_PROGRESS_STATUSES = new Set(['en curso', 'no iniciada', 'pendiente']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

const round2 = (value) => Math.round(value * 100) / 100;
const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};
const optionalNumber = (value) => (value === null || value === undefined || value === '' ? null : toNumber(value));
const text = (value) => String(value ?? '').trim();
const isIsoDate = (value) => ISO_DATE.test(text(value));
const byText = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { sensitivity: 'base' });
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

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

/** Year of a talent certification: "Año", else the obtained date, else the completion date. */
export function certificationYear(record) {
  const year = Number(record?.obtainedYear);
  if (record?.obtainedYear !== null && record?.obtainedYear !== undefined && record?.obtainedYear !== '' && Number.isInteger(year)) return year;
  const date = [record?.obtainedDate, record?.completedDate].find(isIsoDate);
  return date ? Number(text(date).slice(0, 4)) : null;
}

/** Report row of a plan row (`kind` = 'certification' or 'course'). */
function planReportRow(row, kind) {
  return {
    id: row.id,
    kind,
    origin: 'plan',
    planIds: [row.id],
    talentId: row.talentId || '',
    talentName: text(row.talentName),
    courseId: row.courseId || '',
    course: planCourseName(row),
    status: text(row.status),
    progress: optionalNumber(row.progress),
    estimatedHours: toNumber(row.estimatedHours),
    dedicatedHours: toNumber(row.dedicatedHours),
    startDate: text(row.startDate),
    plannedEndDate: text(row.plannedEndDate),
    actualEndDate: text(row.actualEndDate),
    obtainedDate: '',
    renewalDate: '',
    completedDate: '',
    year: planRowYear(row),
  };
}

/** Report row of a talent certification; its status is the effective one on `today`. */
function certificationReportRow(record, today) {
  return {
    id: record.id,
    kind: 'certification',
    origin: 'talent',
    planIds: [],
    talentId: record.talentId || '',
    talentName: text(record.talentName),
    courseId: record.courseId || '',
    course: text(record.courseName),
    status: text(effectiveCertificationStatus(record, record, today)),
    progress: null,
    estimatedHours: 0,
    dedicatedHours: 0,
    startDate: '',
    plannedEndDate: '',
    actualEndDate: '',
    obtainedDate: text(record.obtainedDate),
    renewalDate: text(record.renewalDate),
    completedDate: text(record.completedDate),
    year: certificationYear(record),
  };
}

const pairKey = (talentId, courseId) => `${talentId}\u0000${courseId}`;
const planRecency = (row) => [row.year ?? -Infinity, row.startDate || row.plannedEndDate || row.actualEndDate || ''];
const moreRecent = (a, b) => {
  const [ya, da] = planRecency(a);
  const [yb, db] = planRecency(b);
  return ya !== yb ? ya > yb : da > db;
};

/**
 * Rows of the "Certificaciones" tab: talent certifications merged with the plan certification
 * rows of the same talent and catalog course (see the dedupe rule in the module comment).
 */
export function certificationReportRows(plan = [], certifications = [], today = '') {
  const planRows = (plan || []).filter((row) => row && !isInternalCoursePlanRow(row)).map((row) => planReportRow(row, 'certification'));
  const matches = new Map();
  const talentKeys = new Set((certifications || []).filter(Boolean).map((record) => pairKey(record.talentId, record.courseId)));
  const unmatched = [];
  for (const row of planRows) {
    const key = pairKey(row.talentId, row.courseId);
    if (row.talentId && talentKeys.has(key)) matches.set(key, [...(matches.get(key) || []), row]);
    else unmatched.push(row);
  }
  const merged = (certifications || []).filter(Boolean).map((record) => {
    const base = certificationReportRow(record, today);
    const linked = matches.get(pairKey(record.talentId, record.courseId)) || [];
    if (!linked.length) return base;
    const latest = linked.reduce((best, row) => (moreRecent(row, best) ? row : best));
    return {
      ...base,
      origin: 'both',
      planIds: linked.map((row) => row.id),
      course: base.course || latest.course,
      progress: latest.progress,
      estimatedHours: round2(linked.reduce((sum, row) => sum + row.estimatedHours, 0)),
      dedicatedHours: round2(linked.reduce((sum, row) => sum + row.dedicatedHours, 0)),
      startDate: latest.startDate,
      plannedEndDate: latest.plannedEndDate,
      actualEndDate: latest.actualEndDate,
      year: base.year ?? latest.year,
    };
  });
  return [...merged, ...unmatched];
}

/**
 * Report rows of a tab ('certifications', 'courses' or 'all'). `certifications` are the talent
 * certification records and `today` (YYYY-MM-DD) resolves their effective status.
 */
export function trainingRowsOfTab(plan = [], tab = DEFAULT_TRAINING_REPORT_TAB, { certifications = [], today = '' } = {}) {
  const courses = () => (plan || []).filter((row) => row && isInternalCoursePlanRow(row)).map((row) => planReportRow(row, 'course'));
  if (tab === 'courses') return courses();
  const certificationRows = certificationReportRows(plan, certifications, today);
  return tab === 'all' ? [...certificationRows, ...courses()] : certificationRows;
}

const statusOrderOf = (tab) => (tab === 'courses' ? PLAN_STATUS_DEFAULTS : [...PLAN_STATUS_DEFAULTS, ...CERTIFICATION_STATUSES, EXPIRED_CERTIFICATION_STATUS]);
const statusKey = (row) => text(row?.status).toLowerCase();
const isCompleted = (row) => COMPLETED_STATUSES.has(statusKey(row));
const isInProgress = (row) => IN_PROGRESS_STATUSES.has(statusKey(row));
const isExpired = (row) => statusKey(row) === EXPIRED_CERTIFICATION_STATUS.toLowerCase();
/** Renewal not finished yet whose date is within RENEWAL_HORIZON_DAYS of `today` (or past). */
const isRenewalDue = (row, today) => Boolean(today) && isIsoDate(row?.renewalDate) && !text(row?.completedDate) && row.renewalDate <= addDays(today, RENEWAL_HORIZON_DAYS);
const yearKeyOf = (row) => (row?.year === null || row?.year === undefined ? NO_VALUE_FILTER : String(row.year));
const optionList = (values, labels) => values.map((value) => ({ value, label: labels[value] }));

/**
 * Options of the report filters for the rows of one tab: years (newest first, "Sin fecha" last),
 * people and courses by name, statuses (defaults first, then any other, "Sin informar" last), and
 * the origins and types present.
 */
export function trainingReportFilterOptions(rows = [], tab = DEFAULT_TRAINING_REPORT_TAB) {
  const list = (rows || []).filter(Boolean);
  const years = [...new Set(list.map(yearKeyOf))]
    .sort((a, b) => (a === NO_VALUE_FILTER) - (b === NO_VALUE_FILTER) || Number(b) - Number(a))
    .map((value) => ({ value, label: value === NO_VALUE_FILTER ? NO_DATE_LABEL : value }));
  const people = new Map();
  for (const row of list) if (row.talentId && !people.has(row.talentId)) people.set(row.talentId, text(row.talentName) || row.talentId);
  const courses = [...new Set(list.map((row) => row.course).filter(Boolean))].sort(byText);
  const statuses = countBy(list, (row) => row.status, { order: statusOrderOf(tab), keepEmpty: false })
    .map((item) => ({ value: item.label === EMPTY_LABEL ? NO_VALUE_FILTER : item.label, label: item.label }));
  const present = (key, labels) => optionList(Object.keys(labels).filter((value) => list.some((row) => row[key] === value)), labels);
  return {
    years,
    people: [...people].map(([value, label]) => ({ value, label })).sort((a, b) => byText(a.label, b.label)),
    courses: courses.map((value) => ({ value, label: value })),
    statuses,
    origins: present('origin', ORIGINS),
    kinds: present('kind', KINDS),
  };
}

/**
 * Rows matching every filter: `{ year, talentId, course, status, origin, kind }`
 * ('all' / '' = no filter).
 */
export function filterTrainingReportRows(rows = [], filters = {}) {
  const active = (value) => value !== undefined && value !== null && value !== '' && value !== ALL_FILTER;
  return (rows || []).filter(Boolean).filter((row) => {
    if (active(filters.year) && yearKeyOf(row) !== String(filters.year)) return false;
    if (active(filters.talentId) && row.talentId !== filters.talentId) return false;
    if (active(filters.course) && row.course !== filters.course) return false;
    if (active(filters.status)) {
      if (filters.status === NO_VALUE_FILTER ? text(row.status) : text(row.status) !== filters.status) return false;
    }
    if (active(filters.origin) && row.origin !== filters.origin) return false;
    if (active(filters.kind) && row.kind !== filters.kind) return false;
    return true;
  });
}

/** Detail of one report row, as shown when a year is expanded and in the export. */
export function trainingDetailRow(row) {
  return {
    id: row.id,
    kind: KINDS[row.kind] || '',
    origin: ORIGINS[row.origin] || '',
    talentName: row.talentName,
    course: row.course,
    status: row.status,
    progress: row.progress,
    estimatedHours: row.estimatedHours,
    dedicatedHours: row.dedicatedHours,
    startDate: row.startDate,
    plannedEndDate: row.plannedEndDate,
    actualEndDate: row.actualEndDate,
    obtainedDate: row.obtainedDate,
    renewalDate: row.renewalDate,
  };
}

const detailOrder = (a, b) => byText(a.talentName, b.talentName) || byText(a.course, b.course) || byText(a.kind, b.kind)
  || (a.startDate || a.obtainedDate).localeCompare(b.startDate || b.obtainedDate);

/**
 * Summary of the (filtered) rows of one tab: totals (rows, people, completed / obtained, in
 * progress, expired, renewals due, certifications, courses, hours), counts by status and by
 * course, and per year (newest first, "Sin fecha" last) the totals plus the detail rows behind
 * them, so a year can be expanded in place.
 */
export function summarizeTrainingReportTab(rows = [], { tab = DEFAULT_TRAINING_REPORT_TAB, today = '' } = {}) {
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
    inProgress: list.filter(isInProgress).length,
    expired: list.filter(isExpired).length,
    renewalDue: list.filter((row) => isRenewalDue(row, today)).length,
    certifications: list.filter((row) => row.kind === 'certification').length,
    courses: list.filter((row) => row.kind === 'course').length,
    estimatedHours: round2(list.reduce((sum, row) => sum + toNumber(row.estimatedHours), 0)),
    dedicatedHours: round2(list.reduce((sum, row) => sum + toNumber(row.dedicatedHours), 0)),
    byStatus: countBy(list, (row) => row.status, { order: statusOrderOf(tab) }),
    byCourse: countBy(list, (row) => row.course),
    byYear,
  };
}

// ---------------------------------------------------------------------------
// Headers and export
// ---------------------------------------------------------------------------

const formatNumber = (value) => (value === null || value === undefined ? '' : Number(value).toLocaleString('es-ES', { maximumFractionDigits: 2 }));
/** Headers of the "Cursos" tab (the other tabs add their columns, see the functions below). */
export const TRAINING_YEAR_HEADERS = ['Año', 'Filas', 'Personas', 'Completadas', 'Horas estimadas', 'Horas dedicadas'];
export const TRAINING_DETAIL_HEADERS = ['Año', 'QA', 'Curso/Certificado', 'Estado', 'Avance (%)', 'Horas estimadas', 'Horas dedicadas', 'Fecha inicio', 'Fecha fin prevista', 'Fecha fin real'];

/** Detail columns of a tab, without the year: `{ key, header }` (keys of trainingDetailRow). */
export function trainingDetailColumns(tab = DEFAULT_TRAINING_REPORT_TAB) {
  const plan = [
    ['status', 'Estado'], ['progress', 'Avance (%)'], ['estimatedHours', 'Horas estimadas'], ['dedicatedHours', 'Horas dedicadas'],
    ['startDate', 'Fecha inicio'], ['plannedEndDate', 'Fecha fin prevista'], ['actualEndDate', 'Fecha fin real'],
  ];
  const leading = {
    courses: [['talentName', 'QA'], ['course', 'Curso/Certificado']],
    certifications: [['talentName', 'QA'], ['course', 'Certificación'], ['origin', 'Origen']],
    all: [['kind', 'Tipo'], ['talentName', 'QA'], ['course', 'Curso/Certificado'], ['origin', 'Origen']],
  }[tab] || [];
  const certificationDates = tab === 'courses' ? [] : [['obtainedDate', 'Fecha de obtención'], ['renewalDate', 'Fecha de renovación']];
  return [...leading, ...plan, ...certificationDates].map(([key, header]) => ({ key, header }));
}

const NUMBER_KEYS = new Set(['progress', 'estimatedHours', 'dedicatedHours']);

/** Per-year headers of a tab. */
export function trainingYearHeaders(tab = DEFAULT_TRAINING_REPORT_TAB) {
  return tab === 'courses' ? TRAINING_YEAR_HEADERS : ['Año', 'Filas', 'Personas', 'Obtenidas/completadas', 'Horas estimadas', 'Horas dedicadas'];
}

/** Detail headers of a tab, "Año" first (the on-screen detail drops it). */
export function trainingDetailHeaders(tab = DEFAULT_TRAINING_REPORT_TAB) {
  return ['Año', ...trainingDetailColumns(tab).map((column) => column.header)];
}

/** Exported detail cells of a row in a tab, without the year (numbers formatted). */
export function trainingDetailCells(row, tab = DEFAULT_TRAINING_REPORT_TAB) {
  return trainingDetailColumns(tab).map(({ key }) => (NUMBER_KEYS.has(key) ? formatNumber(row[key]) : row[key]));
}

/**
 * KPI cards of a tab, in on-screen order: `{ id, label, value, display, detail, hours, records }`.
 * `value` is the raw figure, `display` its text (hours formatted, "N de M" when filtered),
 * `hours` marks the hour cards and `records` are the (filtered) report rows behind the card, used
 * to navigate to them.
 * - Cursos: Cursos, Personas, Completadas, Horas estimadas, Horas dedicadas.
 * - Certificaciones: Certificaciones, Personas, Obtenidas, En curso/pendientes, Caducadas,
 *   Renovación próxima, Horas estimadas, Horas dedicadas.
 * - Certificaciones y cursos: Total, Certificaciones, Cursos, Personas, En curso/pendientes,
 *   Caducadas, Renovación próxima, Horas estimadas, Horas dedicadas and, last, "Certificaciones y
 *   cursos completados".
 */
export function trainingReportCards(rows = [], { tab = DEFAULT_TRAINING_REPORT_TAB, today = '', totalCount } = {}) {
  const list = (rows || []).filter(Boolean);
  const total = totalCount ?? list.length;
  const card = (id, label, records, extra = {}) => ({ id, label, value: records.length, display: String(records.length), detail: '', hours: false, records, ...extra });
  const hoursCard = (id, label) => {
    const value = round2(list.reduce((sum, row) => sum + toNumber(row[id]), 0));
    return card(id, label, list.filter((row) => toNumber(row[id]) > 0), { value, display: formatNumber(value), hours: true });
  };
  const totalLabel = { courses: 'Cursos', certifications: 'Certificaciones', all: 'Total' }[tab] || 'Certificaciones';
  const totalCard = card('total', totalLabel, list, { display: list.length === total ? String(total) : `${list.length} de ${total}` });
  const peopleCount = new Set(list.map((row) => row.talentId).filter(Boolean)).size;
  const people = card('people', 'Personas', list.filter((row) => row.talentId), { value: peopleCount, display: String(peopleCount) });
  const completed = list.filter(isCompleted);
  const hours = [hoursCard('estimatedHours', 'Horas estimadas'), hoursCard('dedicatedHours', 'Horas dedicadas')];
  if (tab === 'courses') return [totalCard, people, card('completed', 'Completadas', completed), ...hours];
  const tracking = [
    card('inProgress', 'En curso/pendientes', list.filter(isInProgress)),
    card('expired', 'Caducadas', list.filter(isExpired)),
    card('renewalDue', 'Renovación próxima', list.filter((row) => isRenewalDue(row, today)), { detail: `≤ ${RENEWAL_HORIZON_DAYS} días o vencida` }),
  ];
  if (tab === 'all') {
    return [
      totalCard,
      card('certifications', 'Certificaciones', list.filter((row) => row.kind === 'certification')),
      card('courses', 'Cursos', list.filter((row) => row.kind === 'course')),
      people,
      ...tracking,
      ...hours,
      card('completed', 'Certificaciones y cursos completados', completed),
    ];
  }
  return [totalCard, people, card('completed', 'Obtenidas', completed), ...tracking, ...hours];
}

/** Exported counters of a tab, `[label, value]`: the on-screen cards, same labels and order. */
export function trainingReportCounters(rows = [], options = {}) {
  return trainingReportCards(rows, options).map((item) => [
    item.detail ? `${item.label} (${item.detail})` : item.label,
    item.hours || item.id === 'total' ? item.display : item.value,
  ]);
}

/** Personas > Formación sub-tab of each source of the report rows. */
export const TRAINING_NAVIGATION_TABS = { certifications: 'talentCertifications', plan: 'trainingPlan' };

/**
 * Where the report rows behind a card live: talent certifications ("Certificaciones por talento")
 * and plan rows ("Plan de formación"); a merged row belongs to both (its talent certification and
 * its linked plan rows). `trainingTab` is the sub-tab to open: `prefer` ('certifications' or
 * 'plan') when that source holds some of the rows, else the source holding most of the rows (ties
 * go to the certifications). Both id lists travel so each panel can show its own part. null when
 * there is nothing to open.
 */
export function trainingNavigationTarget(records = [], { prefer = '' } = {}) {
  const list = (records || []).filter(Boolean);
  const certificationIds = [...new Set(list.filter((row) => row.origin !== 'plan').map((row) => row.id))];
  const planIds = [...new Set(list.flatMap((row) => row.planIds || []))];
  if (!certificationIds.length && !planIds.length) return null;
  const planOnlyRows = list.filter((row) => row.origin === 'plan').length;
  let source = certificationIds.length >= planOnlyRows ? 'certifications' : 'plan';
  if (prefer === 'plan' && planIds.length) source = 'plan';
  if (prefer === 'certifications' && certificationIds.length) source = 'certifications';
  if (source === 'certifications' && !certificationIds.length) source = 'plan';
  return { trainingTab: TRAINING_NAVIGATION_TABS[source], certificationIds, planIds };
}

/** Preferred destination of a card: hours live in the plan, expiry and renewals in the certifications. */
export function trainingCardPreference(cardId) {
  if (cardId === 'estimatedHours' || cardId === 'dedicatedHours') return 'plan';
  if (cardId === 'expired' || cardId === 'renewalDue') return 'certifications';
  return '';
}

const FILE_TITLES = { certifications: 'Formación certificaciones', courses: 'Formación cursos', all: 'Formación certificaciones y cursos' };

/**
 * Report export (see src/reportExport.js) of one tab (`rows` = its filtered report rows and
 * `summary` their summary): on-screen counters, the applied filters (with their labels), the
 * per-year table and every detail row grouped by year.
 */
export function buildTrainingReportExport({ tab = DEFAULT_TRAINING_REPORT_TAB, rows = [], summary, totalCount = summary.total, today = '', filters = {}, filterLabels = {}, generatedAt = '' }) {
  const tabLabel = TRAINING_REPORT_TABS.find((item) => item.id === tab)?.label || TRAINING_REPORT_TABS[0].label;
  const set = (value) => value && value !== ALL_FILTER;
  const applied = [
    ['Año', set(filters.year) ? (filters.year === NO_VALUE_FILTER ? NO_DATE_LABEL : String(filters.year)) : ''],
    ['Tipo', set(filters.kind) ? (KINDS[filters.kind] || filters.kind) : ''],
    ['Persona', set(filters.talentId) ? (filterLabels.talent || filters.talentId) : ''],
    ['Curso/Certificado', set(filters.course) ? filters.course : ''],
    ['Estado', set(filters.status) ? (filters.status === NO_VALUE_FILTER ? EMPTY_LABEL : filters.status) : ''],
    ['Origen', set(filters.origin) ? (ORIGINS[filters.origin] || filters.origin) : ''],
  ].filter(([, value]) => value);
  const yearCells = (year) => [year.label, year.rows, year.people, year.completed, formatNumber(year.estimatedHours), formatNumber(year.dedicatedHours)];
  return {
    title: `Informe de formación · ${tabLabel}`,
    fileTitle: FILE_TITLES[tab] || FILE_TITLES.certifications,
    generatedAt,
    counters: trainingReportCounters(rows, { tab, today, totalCount }),
    filters: applied,
    tables: [
      { heading: 'Por año', headers: trainingYearHeaders(tab), rows: summary.byYear.map(yearCells) },
      { heading: 'Detalle', headers: trainingDetailHeaders(tab), rows: summary.byYear.flatMap((year) => year.records.map((row) => [year.label, ...trainingDetailCells(row, tab)])) },
    ],
  };
}
