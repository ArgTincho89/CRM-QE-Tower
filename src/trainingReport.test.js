import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TRAINING_DETAIL_HEADERS, TRAINING_REPORT_TABS, TRAINING_YEAR_HEADERS, buildTrainingReportExport, filterTrainingReportRows, isInternalCoursePlanRow,
  planCourseName, summarizeTrainingReportTab, trainingReportFilterOptions, trainingRowsOfTab,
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

test('report tabs are Formación (certifications) and Cursos', () => {
  assert.deepEqual(TRAINING_REPORT_TABS.map((tab) => tab.label), ['Formación', 'Cursos']);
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

test('filter options list years (Sin fecha last), people, courses and statuses of the tab', () => {
  const options = trainingReportFilterOptions(trainingRowsOfTab(plan, 'courses'));
  assert.deepEqual(options.years, [{ value: '2026', label: '2026' }, { value: '2025', label: '2025' }, { value: 'none', label: 'Sin fecha' }]);
  assert.deepEqual(options.people, [{ value: 'T1', label: 'Ana' }, { value: 'T2', label: 'Bruno' }, { value: 'T3', label: 'Carla' }]);
  assert.deepEqual(options.courses.map((option) => option.value), ['Formación-CTTI-Modelo de Qualitat', 'Taller interno libre']);
  assert.deepEqual(options.statuses, [{ value: 'No iniciada', label: 'No iniciada' }, { value: 'En curso', label: 'En curso' }, { value: 'none', label: 'Sin informar' }]);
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
});

test('summary totals, counts and per-year detail rows behind each year', () => {
  const summary = summarizeTrainingReportTab(trainingRowsOfTab(plan, 'courses'));
  assert.equal(summary.total, 3);
  assert.equal(summary.people, 3);
  assert.equal(summary.completed, 0);
  assert.equal(summary.estimatedHours, 12);
  assert.equal(summary.dedicatedHours, 16);
  assert.deepEqual(summary.byCourse, [{ label: 'Formación-CTTI-Modelo de Qualitat', count: 2 }, { label: 'Taller interno libre', count: 1 }]);
  assert.deepEqual(summary.byYear.map((year) => [year.key, year.label, year.rows, year.people, year.estimatedHours, year.dedicatedHours]), [
    ['2026', '2026', 1, 1, 8, 14], ['2025', '2025', 1, 1, 4, 0], ['none', 'Sin fecha', 1, 1, 0, 2],
  ]);
  assert.deepEqual(summary.byYear[0].records, [{
    id: 'P2', talentName: 'Bruno', course: 'Formación-CTTI-Modelo de Qualitat', status: 'No iniciada', progress: 175, estimatedHours: 8, dedicatedHours: 14,
    startDate: '2026-08-13', plannedEndDate: '', actualEndDate: '',
  }]);
  assert.equal(summary.byYear[2].records[0].progress, null);
  assert.deepEqual(summarizeTrainingReportTab([]).byYear, []);
});

test('export carries counters, applied filters, the year table and every detail row', () => {
  const rows = trainingRowsOfTab(plan, 'courses');
  const summary = summarizeTrainingReportTab(filterTrainingReportRows(rows, { talentId: 'T1' }));
  const report = buildTrainingReportExport({ tab: 'courses', summary, totalCount: rows.length, filters: { year: 'all', talentId: 'T1', course: 'all', status: 'all' }, filterLabels: { talent: 'Ana' }, generatedAt: '2026-12-04 10:00' });
  assert.equal(report.title, 'Informe de formación · Cursos');
  assert.equal(reportExportFilename(report.fileTitle, '2026-12-04', 'xlsx'), 'informe-formacion-cursos-2026-12-04.xlsx');
  assert.equal(report.generatedAt, '2026-12-04 10:00');
  assert.deepEqual(report.counters[0], ['Filas mostradas', '1 de 3']);
  assert.deepEqual(report.filters, [['Persona', 'Ana']]);
  assert.deepEqual(report.tables[0].headers, TRAINING_YEAR_HEADERS);
  assert.deepEqual(report.tables[0].rows, [['2025', 1, 1, 0, '4', '0']]);
  assert.deepEqual(report.tables[1].headers, TRAINING_DETAIL_HEADERS);
  assert.deepEqual(report.tables[1].rows, [['2025', 'Ana', 'Taller interno libre', 'En curso', '', '4', '0', '', '2025-11-30', '']]);
  const certifications = buildTrainingReportExport({ summary: summarizeTrainingReportTab(trainingRowsOfTab(plan)), filters: { status: 'none', year: 'none' } });
  assert.equal(certifications.title, 'Informe de formación · Formación');
  assert.equal(reportExportFilename(certifications.fileTitle, '2026-12-04', 'pdf'), 'informe-formacion-certificaciones-2026-12-04.pdf');
  assert.deepEqual(certifications.filters, [['Año', 'Sin fecha'], ['Estado', 'Sin informar']]);
});
