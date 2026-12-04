import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ORIGINS, TRAINING_DETAIL_HEADERS, TRAINING_REPORT_TABS, TRAINING_YEAR_HEADERS, buildTrainingReportExport, certificationReportRows, certificationYear,
  filterTrainingReportRows, isInternalCoursePlanRow, planCourseName, summarizeTrainingReportTab, trainingCardPreference, trainingDetailColumns, trainingDetailHeaders,
  trainingNavigationTarget, trainingReportCards, trainingReportFilterOptions, trainingRowsOfTab, trainingYearHeaders,
} from './trainingReport.js';
import { reportExportFilename } from './reportExport.js';

// Synthetic data only.
const plan = [
  { id: 'P1', talentId: 'T1', talentName: 'Ana', courseId: 'C1', courseLabel: 'ISTQB Foundation (CTFL)', catalogCourseTypes: 'Certificación oficial', status: 'Completada', progress: 100, estimatedHours: 40, dedicatedHours: 42, startDate: '2026-02-01' },
  { id: 'P2', talentId: 'T2', talentName: 'Bruno', courseId: 'C2', courseLabel: 'Formación-CTTI-Modelo de Qualitat', catalogCourseTypes: 'Formación', status: 'No iniciada', progress: 175, estimatedHours: 8, dedicatedHours: 14, startDate: '2026-08-13' },
  { id: 'P3', talentId: 'T1', talentName: 'Ana', courseId: null, courseName: 'Taller interno libre', courseLabel: 'Taller interno libre', status: 'En curso', estimatedHours: 4, dedicatedHours: null, plannedEndDate: '2025-11-30' },
  { id: 'P4', talentId: 'T3', talentName: 'Carla', courseId: 'C2', courseLabel: 'Formación-CTTI-Modelo de Qualitat', catalogCourseTypes: 'Formaciones', status: '', progress: null, estimatedHours: '', dedicatedHours: 2 },
  { id: 'P5', talentId: 'T3', talentName: 'Carla', courseId: 'C3', courseLabel: 'Azure Fundamentals', catalogCourseTypes: '', status: 'En curso', estimatedHours: 10, startDate: '2025-03-01' },
  null,
];

// Talent certifications (as /api/talent-certifications returns them, with the catalog validity).
const certifications = [
  // Same talent + course as plan row P1: merged into one row.
  { id: 'TC1', talentId: 'T1', talentName: 'Ana', courseId: 'C1', courseName: 'ISTQB Foundation (CTFL)', status: 'Obtenida', obtainedDate: '2026-03-15', obtainedYear: 2026, renewalDate: '2027-06-15', noExpiry: true },
  { id: 'TC2', talentId: 'T2', talentName: 'Bruno', courseId: 'C4', courseName: 'ISTQB Test Manager', status: 'Pendiente', obtainedYear: null, completedDate: '2024-06-01' },
  { id: 'TC3', talentId: 'T4', talentName: 'Diego', courseId: 'C1', courseName: 'ISTQB Foundation (CTFL)', status: 'Obtenida', obtainedDate: '2020-01-10', validityMonths: 36, noExpiry: false },
  { id: 'TC4', talentId: 'T4', talentName: 'Diego', courseId: 'C5', courseName: 'ISTQB Agile', status: 'Obtenida', obtainedYear: 2023, renewalDate: '2026-12-20' },
  { id: 'TC5', talentId: 'T5', talentName: 'Eva', courseId: 'C5', courseName: 'ISTQB Agile', status: 'Pendiente' },
];
const TODAY = '2026-12-04';
const options = { certifications, today: TODAY };

test('report tabs are Certificaciones, Cursos and Certificaciones y cursos', () => {
  assert.deepEqual(TRAINING_REPORT_TABS.map((tab) => [tab.id, tab.label]), [['certifications', 'Certificaciones'], ['courses', 'Cursos'], ['all', 'Certificaciones y cursos']]);
});

test('internal courses are catalog "Formación" entries and free-text courses; the rest are certifications', () => {
  assert.equal(isInternalCoursePlanRow(plan[0]), false);
  assert.equal(isInternalCoursePlanRow(plan[1]), true);
  assert.equal(isInternalCoursePlanRow(plan[2]), true, 'free text never is an official certification');
  assert.equal(isInternalCoursePlanRow(plan[3]), true, '"Formaciones" also marks a course');
  assert.equal(isInternalCoursePlanRow(plan[4]), false, 'catalog entries without type stay with certifications');
  assert.equal(isInternalCoursePlanRow(null), false);
  assert.deepEqual(trainingRowsOfTab(plan, 'certifications').map((row) => row.id), ['P1', 'P5']);
  assert.deepEqual(trainingRowsOfTab(plan, 'courses').map((row) => row.id), ['P2', 'P3', 'P4']);
  assert.equal(planCourseName({ catalogCourseName: '', courseName: ' Libre ' }), 'Libre');
});

test('certification year is "Año", else the obtained date, else the completion date', () => {
  assert.equal(certificationYear({ obtainedYear: 2021, obtainedDate: '2025-01-01' }), 2021);
  assert.equal(certificationYear({ obtainedYear: '', obtainedDate: '2025-01-01', completedDate: '2026-01-01' }), 2025);
  assert.equal(certificationYear({ obtainedYear: null, obtainedDate: 'bad', completedDate: '2024-06-01' }), 2024);
  assert.equal(certificationYear({}), null);
});

test('certifications tab: every talent certification plus plan certifications, one row per talent + course', () => {
  const rows = certificationReportRows(plan, certifications, TODAY);
  assert.deepEqual(rows.map((row) => [row.id, row.origin, row.year, row.status]), [
    ['TC1', 'both', 2026, 'Obtenida'],
    ['TC2', 'talent', 2024, 'Pendiente'],
    ['TC3', 'talent', 2020, 'Caducada'],
    ['TC4', 'talent', 2023, 'Obtenida'],
    ['TC5', 'talent', null, 'Pendiente'],
    ['P5', 'plan', 2025, 'En curso'],
  ]);
  // The merged row keeps the certification status and dates and takes the plan hours and dates.
  const merged = rows[0];
  assert.equal(merged.obtainedDate, '2026-03-15');
  assert.equal(merged.renewalDate, '2027-06-15');
  assert.equal(merged.progress, 100);
  assert.equal(merged.estimatedHours, 40);
  assert.equal(merged.dedicatedHours, 42);
  assert.equal(merged.startDate, '2026-02-01');
  assert.deepEqual(trainingRowsOfTab(plan, 'certifications', options).map((row) => row.id), rows.map((row) => row.id));
});

test('merging sums the hours of every matching plan row, takes the latest dates and falls back to the plan year', () => {
  const twoRows = [
    { id: 'A', talentId: 'T9', courseId: 'C9', courseLabel: 'Cert', catalogCourseTypes: 'Certificación oficial', status: 'Completada', progress: 100, estimatedHours: 10, dedicatedHours: 5, startDate: '2024-01-01' },
    { id: 'B', talentId: 'T9', courseId: 'C9', courseLabel: 'Cert', catalogCourseTypes: 'Certificación oficial', status: 'En curso', progress: 30, estimatedHours: 6, dedicatedHours: 2.5, startDate: '2025-05-01' },
    { id: 'C', talentId: 'T8', courseId: 'C9', courseLabel: 'Cert', catalogCourseTypes: 'Certificación oficial', status: 'En curso', startDate: '2025-05-01' },
  ];
  const rows = certificationReportRows(twoRows, [{ id: 'X', talentId: 'T9', talentName: 'Ivo', courseId: 'C9', courseName: 'Cert', status: 'Pendiente' }], TODAY);
  assert.deepEqual(rows.map((row) => [row.id, row.origin]), [['X', 'both'], ['C', 'plan']]);
  assert.deepEqual([rows[0].estimatedHours, rows[0].dedicatedHours, rows[0].progress, rows[0].startDate, rows[0].year, rows[0].status], [16, 7.5, 30, '2025-05-01', 2025, 'Pendiente']);
});

test('plan rows of internal courses are never merged with a talent certification', () => {
  const rows = trainingRowsOfTab(plan, 'all', { certifications: [{ id: 'X', talentId: 'T2', courseId: 'C2', courseName: 'Formación-CTTI-Modelo de Qualitat', status: 'Obtenida' }], today: TODAY });
  assert.deepEqual(rows.map((row) => [row.id, row.kind, row.origin]), [
    ['X', 'certification', 'talent'], ['P1', 'certification', 'plan'], ['P5', 'certification', 'plan'],
    ['P2', 'course', 'plan'], ['P3', 'course', 'plan'], ['P4', 'course', 'plan'],
  ]);
});

test('combined tab holds the certification rows and the course rows, told apart by type', () => {
  const rows = trainingRowsOfTab(plan, 'all', options);
  assert.equal(rows.length, 9);
  assert.deepEqual(rows.filter((row) => row.kind === 'course').map((row) => row.id), ['P2', 'P3', 'P4']);
  const filterOptions = trainingReportFilterOptions(rows, 'all');
  assert.deepEqual(filterOptions.kinds, [{ value: 'certification', label: 'Certificación' }, { value: 'course', label: 'Curso' }]);
  assert.deepEqual(filterOptions.origins.map((option) => option.value), ['talent', 'plan', 'both']);
  assert.deepEqual(filterTrainingReportRows(rows, { kind: 'course', year: '2026' }).map((row) => row.id), ['P2']);
  assert.deepEqual(filterTrainingReportRows(rows, { origin: 'both' }).map((row) => row.id), ['TC1']);
  const summary = summarizeTrainingReportTab(rows, { tab: 'all', today: TODAY });
  assert.deepEqual([summary.total, summary.certifications, summary.courses, summary.people], [9, 6, 3, 5]);
});

test('filter options list years (Sin fecha last), people, courses, statuses, origins and types of the tab', () => {
  const courses = trainingReportFilterOptions(trainingRowsOfTab(plan, 'courses'), 'courses');
  assert.deepEqual(courses.years, [{ value: '2026', label: '2026' }, { value: '2025', label: '2025' }, { value: 'none', label: 'Sin fecha' }]);
  assert.deepEqual(courses.people, [{ value: 'T1', label: 'Ana' }, { value: 'T2', label: 'Bruno' }, { value: 'T3', label: 'Carla' }]);
  assert.deepEqual(courses.courses.map((option) => option.value), ['Formación-CTTI-Modelo de Qualitat', 'Taller interno libre']);
  assert.deepEqual(courses.statuses, [{ value: 'No iniciada', label: 'No iniciada' }, { value: 'En curso', label: 'En curso' }, { value: 'none', label: 'Sin informar' }]);
  assert.deepEqual(courses.origins, [{ value: 'plan', label: 'Plan de formación' }]);
  const certs = trainingReportFilterOptions(trainingRowsOfTab(plan, 'certifications', options), 'certifications');
  assert.deepEqual(certs.statuses.map((option) => option.value), ['En curso', 'Obtenida', 'Pendiente', 'Caducada']);
  assert.deepEqual(certs.years.map((option) => option.value), ['2026', '2025', '2024', '2023', '2020', 'none']);
  assert.deepEqual(certs.origins.map((option) => option.label), [ORIGINS.talent, ORIGINS.plan, ORIGINS.both]);
});

test('filters combine year, person, course and status ("none" = without value)', () => {
  const courses = trainingRowsOfTab(plan, 'courses');
  assert.deepEqual(filterTrainingReportRows(courses, {}).map((row) => row.id), ['P2', 'P3', 'P4']);
  assert.deepEqual(filterTrainingReportRows(courses, { year: '2025' }).map((row) => row.id), ['P3']);
  assert.deepEqual(filterTrainingReportRows(courses, { year: 'none' }).map((row) => row.id), ['P4']);
  assert.deepEqual(filterTrainingReportRows(courses, { talentId: 'T2', year: 'all' }).map((row) => row.id), ['P2']);
  assert.deepEqual(filterTrainingReportRows(courses, { course: 'Formación-CTTI-Modelo de Qualitat' }).map((row) => row.id), ['P2', 'P4']);
  assert.deepEqual(filterTrainingReportRows(courses, { status: 'none' }).map((row) => row.id), ['P4']);
  assert.deepEqual(filterTrainingReportRows(courses, { status: 'En curso', talentId: 'T1' }).map((row) => row.id), ['P3']);
  const certs = trainingRowsOfTab(plan, 'certifications', options);
  assert.deepEqual(filterTrainingReportRows(certs, { status: 'Caducada' }).map((row) => row.id), ['TC3']);
  assert.deepEqual(filterTrainingReportRows(certs, { origin: 'talent', course: 'ISTQB Agile' }).map((row) => row.id), ['TC4', 'TC5']);
});

test('course summary totals, counts and per-year detail rows behind each year', () => {
  const summary = summarizeTrainingReportTab(trainingRowsOfTab(plan, 'courses'), { tab: 'courses' });
  assert.equal(summary.total, 3);
  assert.equal(summary.people, 3);
  assert.equal(summary.completed, 0);
  assert.equal(summary.estimatedHours, 12);
  assert.equal(summary.dedicatedHours, 16);
  assert.deepEqual(summary.byStatus.map((item) => item.label), ['No iniciada', 'En curso', 'Completada', 'Sin informar']);
  assert.deepEqual(summary.byCourse, [{ label: 'Formación-CTTI-Modelo de Qualitat', count: 2 }, { label: 'Taller interno libre', count: 1 }]);
  assert.deepEqual(summary.byYear.map((year) => [year.key, year.label, year.rows, year.people, year.estimatedHours, year.dedicatedHours]), [
    ['2026', '2026', 1, 1, 8, 14], ['2025', '2025', 1, 1, 4, 0], ['none', 'Sin fecha', 1, 1, 0, 2],
  ]);
  assert.deepEqual(summary.byYear[0].records, [{
    id: 'P2', kind: 'Curso', origin: 'Plan de formación', talentName: 'Bruno', course: 'Formación-CTTI-Modelo de Qualitat', status: 'No iniciada', progress: 175, estimatedHours: 8, dedicatedHours: 14,
    startDate: '2026-08-13', plannedEndDate: '', actualEndDate: '', obtainedDate: '', renewalDate: '',
  }]);
  assert.equal(summary.byYear[2].records[0].progress, null);
  assert.deepEqual(summarizeTrainingReportTab([]).byYear, []);
});

test('certification summary counts obtained, in progress, expired and renewals due', () => {
  const summary = summarizeTrainingReportTab(trainingRowsOfTab(plan, 'certifications', options), { tab: 'certifications', today: TODAY });
  assert.deepEqual([summary.total, summary.people, summary.completed, summary.inProgress, summary.expired], [6, 5, 2, 3, 1]);
  assert.equal(summary.renewalDue, 1, 'TC4 renews within 90 days; TC1 renews later');
  assert.equal(summarizeTrainingReportTab(trainingRowsOfTab(plan, 'certifications', options)).renewalDue, 0, 'no date, no renewal count');
  assert.deepEqual(summary.byStatus.map((item) => [item.label, item.count]), [['No iniciada', 0], ['En curso', 1], ['Completada', 0], ['Obtenida', 2], ['Pendiente', 2], ['Caducada', 1]]);
  assert.deepEqual(summary.byYear.map((year) => [year.label, year.rows, year.completed]), [['2026', 1, 1], ['2025', 1, 0], ['2024', 1, 0], ['2023', 1, 1], ['2020', 1, 0], ['Sin fecha', 1, 0]]);
});

test('detail columns per tab add Origen, Tipo and the certification dates', () => {
  assert.deepEqual(trainingDetailHeaders('courses'), TRAINING_DETAIL_HEADERS);
  assert.deepEqual(trainingYearHeaders('courses'), TRAINING_YEAR_HEADERS);
  assert.deepEqual(trainingDetailHeaders('certifications'), ['Año', 'QA', 'Certificación', 'Origen', 'Estado', 'Avance (%)', 'Horas estimadas', 'Horas dedicadas', 'Fecha inicio', 'Fecha fin prevista', 'Fecha fin real', 'Fecha de obtención', 'Fecha de renovación']);
  assert.deepEqual(trainingDetailColumns('all').slice(0, 4).map((column) => column.header), ['Tipo', 'QA', 'Curso/Certificado', 'Origen']);
  assert.equal(trainingYearHeaders('all')[3], 'Obtenidas/completadas');
});

test('export carries counters, applied filters, the year table and every detail row', () => {
  const rows = trainingRowsOfTab(plan, 'courses');
  const filtered = filterTrainingReportRows(rows, { talentId: 'T1' });
  const summary = summarizeTrainingReportTab(filtered, { tab: 'courses' });
  const report = buildTrainingReportExport({ tab: 'courses', rows: filtered, summary, totalCount: rows.length, filters: { year: 'all', talentId: 'T1', course: 'all', status: 'all' }, filterLabels: { talent: 'Ana' }, generatedAt: '2026-12-04 10:00' });
  assert.equal(report.title, 'Informe de formación · Cursos');
  assert.equal(reportExportFilename(report.fileTitle, '2026-12-04', 'xlsx'), 'informe-formacion-cursos-2026-12-04.xlsx');
  assert.equal(report.generatedAt, '2026-12-04 10:00');
  assert.deepEqual(report.counters, [['Cursos', '1 de 3'], ['Personas', 1], ['Completadas', 0], ['Horas estimadas', '4'], ['Horas dedicadas', '0']]);
  assert.deepEqual(report.filters, [['Persona', 'Ana']]);
  assert.deepEqual(report.tables[0].headers, TRAINING_YEAR_HEADERS);
  assert.deepEqual(report.tables[0].rows, [['2025', 1, 1, 0, '4', '0']]);
  assert.deepEqual(report.tables[1].headers, TRAINING_DETAIL_HEADERS);
  assert.deepEqual(report.tables[1].rows, [['2025', 'Ana', 'Taller interno libre', 'En curso', '', '4', '0', '', '2025-11-30', '']]);
  const certifications = buildTrainingReportExport({ summary: summarizeTrainingReportTab(trainingRowsOfTab(plan)), filters: { status: 'none', year: 'none' } });
  assert.equal(certifications.title, 'Informe de formación · Certificaciones');
  assert.equal(reportExportFilename(certifications.fileTitle, '2026-12-04', 'pdf'), 'informe-formacion-certificaciones-2026-12-04.pdf');
  assert.deepEqual(certifications.filters, [['Año', 'Sin fecha'], ['Estado', 'Sin informar']]);
});

test('certification export lists every merged row with its origin and dates', () => {
  const rows = trainingRowsOfTab(plan, 'certifications', options);
  const summary = summarizeTrainingReportTab(rows, { tab: 'certifications', today: TODAY });
  const report = buildTrainingReportExport({ tab: 'certifications', rows, summary, today: TODAY, filters: { origin: 'both' } });
  assert.deepEqual(report.counters, [
    ['Certificaciones', '6'], ['Personas', 5], ['Obtenidas', 2], ['En curso/pendientes', 3], ['Caducadas', 1], ['Renovación próxima (≤ 90 días o vencida)', 1], ['Horas estimadas', '50'], ['Horas dedicadas', '42'],
  ]);
  assert.deepEqual(report.filters, [['Origen', ORIGINS.both]]);
  assert.equal(report.tables[1].rows.length, 6);
  assert.deepEqual(report.tables[1].rows[0], ['2026', 'Ana', 'ISTQB Foundation (CTFL)', ORIGINS.both, 'Obtenida', '100', '40', '42', '2026-02-01', '', '', '2026-03-15', '2027-06-15']);
  assert.deepEqual(report.tables[1].rows.at(-1), ['Sin fecha', 'Eva', 'ISTQB Agile', ORIGINS.talent, 'Pendiente', '', '0', '0', '', '', '', '', '']);
});

test('combined export has a Tipo column, type counters and all detail rows', () => {
  const rows = trainingRowsOfTab(plan, 'all', options);
  const summary = summarizeTrainingReportTab(rows, { tab: 'all', today: TODAY });
  const report = buildTrainingReportExport({ tab: 'all', rows, summary, totalCount: rows.length, today: TODAY, filters: { kind: 'course' } });
  assert.equal(report.title, 'Informe de formación · Certificaciones y cursos');
  assert.equal(reportExportFilename(report.fileTitle, '2026-12-04', 'xlsx'), 'informe-formacion-certificaciones-y-cursos-2026-12-04.xlsx');
  assert.deepEqual(report.counters.slice(0, 3), [['Total', '9'], ['Certificaciones', 6], ['Cursos', 3]]);
  assert.deepEqual(report.counters.at(-1), ['Certificaciones y cursos completados', 2]);
  assert.deepEqual(report.filters, [['Tipo', 'Curso']]);
  assert.equal(report.tables[1].headers[1], 'Tipo');
  assert.equal(report.tables[1].rows.length, 9);
  assert.deepEqual(report.tables[1].rows.map((row) => row[1]).sort(), [...Array(6).fill('Certificación'), ...Array(3).fill('Curso')]);
  assert.deepEqual(report.tables[0].rows.map((row) => row[0]), ['2026', '2025', '2024', '2023', '2020', 'Sin fecha']);
});

test('KPI cards per tab: labels, order and the rows behind each card', () => {
  const labels = (tab) => trainingReportCards(trainingRowsOfTab(plan, tab, options), { tab, today: TODAY }).map((card) => card.label);
  assert.deepEqual(labels('courses'), ['Cursos', 'Personas', 'Completadas', 'Horas estimadas', 'Horas dedicadas']);
  assert.deepEqual(labels('certifications'), ['Certificaciones', 'Personas', 'Obtenidas', 'En curso/pendientes', 'Caducadas', 'Renovación próxima', 'Horas estimadas', 'Horas dedicadas']);
  assert.deepEqual(labels('all'), ['Total', 'Certificaciones', 'Cursos', 'Personas', 'En curso/pendientes', 'Caducadas', 'Renovación próxima', 'Horas estimadas', 'Horas dedicadas', 'Certificaciones y cursos completados']);
  const rows = trainingRowsOfTab(plan, 'certifications', options);
  const cards = Object.fromEntries(trainingReportCards(rows, { tab: 'certifications', today: TODAY, totalCount: 8 }).map((card) => [card.id, card]));
  assert.equal(cards.total.display, '6 de 8');
  assert.deepEqual(cards.completed.records.map((row) => row.id), ['TC1', 'TC4']);
  assert.deepEqual(cards.renewalDue.records.map((row) => row.id), ['TC4']);
  assert.equal(cards.renewalDue.detail, '≤ 90 días o vencida');
  assert.deepEqual(cards.expired.records.map((row) => row.id), ['TC3']);
  assert.deepEqual([cards.estimatedHours.value, cards.estimatedHours.hours, cards.estimatedHours.records.map((row) => row.id)], [50, true, ['TC1', 'P5']]);
  assert.equal(cards.people.value, 5);
  const empty = trainingReportCards([], { tab: 'courses' });
  assert.ok(empty.every((card) => card.value === 0 && card.records.length === 0), 'cards of an empty tab have nothing to open');
});

test('a card opens the source holding its rows, with the certification and plan ids behind it', () => {
  const rows = trainingRowsOfTab(plan, 'all', options);
  const byId = (...ids) => rows.filter((row) => ids.includes(row.id));
  assert.deepEqual(trainingNavigationTarget(byId('TC4')), { trainingTab: 'talentCertifications', certificationIds: ['TC4'], planIds: [] });
  assert.deepEqual(trainingNavigationTarget(byId('P2', 'P3')), { trainingTab: 'trainingPlan', certificationIds: [], planIds: ['P2', 'P3'] });
  // The merged row TC1 belongs to both sources: its talent certification and plan row P1.
  assert.deepEqual(trainingNavigationTarget(byId('TC1', 'P5')), { trainingTab: 'talentCertifications', certificationIds: ['TC1'], planIds: ['P1', 'P5'] }, 'ties go to the certifications');
  assert.equal(trainingNavigationTarget(byId('TC1', 'P2', 'P3')).trainingTab, 'trainingPlan', 'majority of plan rows');
  assert.equal(trainingNavigationTarget(byId('TC1', 'P5'), { prefer: 'plan' }).trainingTab, 'trainingPlan');
  assert.equal(trainingNavigationTarget(byId('P5'), { prefer: 'certifications' }).trainingTab, 'trainingPlan', 'a preference needs rows in that source');
  assert.equal(trainingNavigationTarget([]), null);
  assert.equal(trainingCardPreference('dedicatedHours'), 'plan');
  assert.equal(trainingCardPreference('renewalDue'), 'certifications');
  assert.equal(trainingCardPreference('total'), '');
});
