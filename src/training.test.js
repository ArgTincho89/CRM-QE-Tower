import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALL_YEARS, CERTIFICATION_STATUS_PLACEHOLDER, NO_DATE_YEAR, NO_CERTIFICATION_LEVEL, addMonths, buildCertificationMatrix, certificationExpiry, certificationExpiryDate, currentCertificationLevel,
  istqbCertificationLevel,
  certificationMatchesFilters, certificationRecommendation, coursePlanDefaults, courseSelectOptions, effectiveCertificationStatus, filterPlanByYear,
  investmentSummary, matchCourseByName, matchTalentByName, nextFreeStrategyYear, planYearOptions, planYearSummary, strategyTargets,
  summarizeCertifications, validityLabel,
} from './training.js';

// Synthetic data only.
test('catalog select lists training courses first, each group by name', () => {
  const options = courseSelectOptions([
    { id: 'c1', name: 'Zeta cert', types: 'Certificación oficial' },
    { id: 'f2', name: 'Beta curso', types: 'Formación' },
    { id: 'f1', name: 'Alfa curso', types: 'formacion' },
    { id: 'x', name: 'Alfa cert', types: '' },
  ]);
  assert.deepEqual(options.map((option) => [option.value, option.group]), [
    ['f1', 'Formaciones'], ['f2', 'Formaciones'], ['x', 'Certificaciones y otros'], ['c1', 'Certificaciones y otros'],
  ]);
});

test('a selected course always sets family and hours; clearing it changes nothing', () => {
  assert.deepEqual(coursePlanDefaults({ family: 'IA', estimatedHours: 12.5 }), { family: 'IA', estimatedHours: '12,5' });
  assert.deepEqual(coursePlanDefaults({ family: '', estimatedHours: null }), { family: '', estimatedHours: '' });
  assert.deepEqual(coursePlanDefaults(undefined), {});
});

test('validity label shows "No expira", months or nothing', () => {
  assert.equal(validityLabel({ noExpiry: true, validityMonths: 12 }), 'No expira');
  assert.equal(validityLabel({ validityMonths: 36 }), '36 meses');
  assert.equal(validityLabel({ validityMonths: null }), '');
});

test('plan years come from "Fecha inicio" with "Sin fecha" and "Todos"', () => {
  const rows = [{ id: 'a', startDate: '2025-02-01' }, { id: 'b', startDate: '' }, { id: 'c', startDate: '2027-01-01' }];
  assert.deepEqual(planYearOptions(rows, 2026).map((option) => option.value), ['2027', '2026', '2025', NO_DATE_YEAR, ALL_YEARS]);
  assert.deepEqual(planYearOptions([], 2026).map((option) => option.label), ['2026', 'Todos']);
  assert.deepEqual(filterPlanByYear(rows, '2025').map((row) => row.id), ['a']);
  assert.deepEqual(filterPlanByYear(rows, NO_DATE_YEAR).map((row) => row.id), ['b']);
  assert.equal(filterPlanByYear(rows, ALL_YEARS).length, 3);
});

test('talent names match in any order, without accents, and partially only when unique', () => {
  const talents = [
    { id: '1', name: 'Pérez, Gómez, Ana' },
    { id: '2', name: 'Luis Ficticio' },
    { id: '3', name: 'Luis Ficticio Segundo' },
    { id: '4', name: 'Marta Prueba' },
  ];
  assert.equal(matchTalentByName('Ana Perez Gomez', talents)?.id, '1');
  assert.equal(matchTalentByName('Luis Ficticio', talents)?.id, '2', 'exact words win over a partial match');
  assert.equal(matchTalentByName('Marta Prueba Tercera', talents)?.id, '4');
  assert.equal(matchTalentByName('Ana Pérez', talents)?.id, '1');
  assert.equal(matchTalentByName('Marta Otra', talents), null, 'one shared word is not enough');
  assert.equal(matchTalentByName('', talents), null);
});

test('certifications match by name, by name without code, or by code', () => {
  const courses = [{ id: 'a', name: 'Cloud Basics' }, { id: 'b', name: 'Fundamentos Nube (NB-100)' }, { id: 'c', name: 'Tester Pro (TP-1)' }];
  assert.equal(matchCourseByName('cloud basics', courses)?.id, 'a');
  assert.equal(matchCourseByName('Cloud Basics (CB-9)', courses)?.id, 'a');
  assert.equal(matchCourseByName('Fundamentos Nube', courses)?.id, 'b');
  assert.equal(matchCourseByName('Otro nombre (TP-1)', courses)?.id, 'c');
  assert.equal(matchCourseByName('Nada', courses), null);
});

test('expiry derives from the obtained date and catalog validity', () => {
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
  assert.equal(addMonths('2024-11-15', 14), '2026-01-15');
  assert.deepEqual(certificationExpiry({ status: 'Obtenida', obtainedDate: '2024-01-10' }, { validityMonths: 36 }), { kind: 'date', date: '2027-01-10' });
  assert.equal(certificationExpiry({ status: 'Obtenida', obtainedDate: '2024-01-10' }, { noExpiry: true }).kind, 'never');
  assert.equal(certificationExpiry({ status: 'Obtenida', obtainedDate: '' }, { validityMonths: 36 }).kind, 'unknown');
  assert.equal(certificationExpiry({ status: 'Pendiente', obtainedDate: '2024-01-10' }, { validityMonths: 36 }).kind, 'unknown');
  assert.equal(effectiveCertificationStatus({ status: 'Obtenida', obtainedDate: '2020-01-01' }, { validityMonths: 12 }, '2026-01-01'), 'Caducada');
  assert.equal(effectiveCertificationStatus({ status: 'Obtenida', obtainedDate: '2020-01-01' }, { noExpiry: true }, '2026-01-01'), 'Obtenida');
});

test('ISTQB level of a catalog entry comes from "Categoría ISTQB", else from an ISTQB name', () => {
  assert.equal(istqbCertificationLevel({ name: 'ISTQB Advanced Test Analyst (CTAL-TA)', istqbCategory: 'Core Advanced' }), 'Advanced');
  assert.equal(istqbCertificationLevel({ name: 'ISTQB Certified Tester AI Testing (CT-AI)', istqbCategory: 'ISTQB Specialist' }), 'Specialist');
  assert.equal(istqbCertificationLevel({ name: 'ISTQB Certified Tester Agile Tester (CTFL-AT)', istqbCategory: 'foundation' }), 'Foundation');
  assert.equal(istqbCertificationLevel({ name: 'Tmap Next foundation', istqbCategory: 'Extras' }), '', 'non-ISTQB names never count');
  assert.equal(istqbCertificationLevel({ name: 'AWS Cloud Practitioner (CLF-C02)', istqbCategory: 'Extras' }), '');
  assert.equal(istqbCertificationLevel({ name: 'istqb ADVANCED Level Security Tester', istqbCategory: '' }), 'Advanced', 'name fallback is case-insensitive');
  assert.equal(istqbCertificationLevel({ name: 'ISTQB Mobile Application Testing Specialist', istqbCategory: 'Otras' }), 'Specialist');
  assert.equal(istqbCertificationLevel({ name: 'ISTQB Foundation Level', istqbCategory: '' }), 'Foundation');
  assert.equal(istqbCertificationLevel({ name: 'Certified Tester (CTFL)' }), 'Foundation', 'CTFL code alone identifies ISTQB');
  assert.equal(istqbCertificationLevel(null), '');
});

test('"Nivel actual" is the highest ISTQB level: Advanced > Specialist > Foundation, else "—"', () => {
  const foundation = { name: 'ISTQB Foundation (CTFL)', istqbCategory: 'Foundation' };
  const specialist = { name: 'ISTQB AI Testing (CT-AI)', istqbCategory: 'ISTQB Specialist' };
  const advanced = { name: 'ISTQB Advanced Test Manager (CTAL-TM)', istqbCategory: 'Core Advanced' };
  const extra = { name: 'AWS Cloud Practitioner', istqbCategory: 'Extras' };
  assert.equal(currentCertificationLevel([foundation, specialist, advanced]), 'Advanced');
  assert.equal(currentCertificationLevel([foundation, specialist, extra]), 'Specialist');
  assert.equal(currentCertificationLevel([extra, foundation]), 'Foundation');
  assert.equal(currentCertificationLevel([extra]), NO_CERTIFICATION_LEVEL);
  assert.equal(currentCertificationLevel([]), '—');
});

test('matrix level counts only obtained (not pending or expired) certifications', () => {
  const courses = [
    { id: 'f', name: 'ISTQB Foundation (CTFL)', istqbCategory: 'Foundation' },
    { id: 's', name: 'ISTQB AI Testing (CT-AI)', istqbCategory: 'ISTQB Specialist' },
    { id: 'a', name: 'ISTQB Advanced Test Analyst (CTAL-TA)', istqbCategory: 'Core Advanced', validityMonths: 12 },
  ];
  const records = [
    { id: '1', talentId: 't1', talentName: 'Ana', courseId: 'f', status: 'Obtenida' },
    { id: '2', talentId: 't1', talentName: 'Ana', courseId: 's', status: 'Pendiente' },
    { id: '3', talentId: 't1', talentName: 'Ana', courseId: 'a', status: 'Obtenida', obtainedDate: '2020-01-01' },
    { id: '4', talentId: 't2', talentName: 'Beto', courseId: 's', status: 'Obtenida' },
    { id: '5', talentId: 't3', talentName: 'Carla', courseId: 'x', courseName: 'ISTQB Advanced Test Manager', status: 'Obtenida' },
    { id: '6', talentId: 't4', talentName: 'Dani', courseId: 's', status: 'Pendiente' },
  ];
  const levels = Object.fromEntries(buildCertificationMatrix(records, courses, '2026-01-01').rows.map((row) => [row.talentName, row.level]));
  assert.deepEqual(levels, { Ana: 'Foundation', Beto: 'Specialist', Carla: 'Advanced', Dani: '—' });
});

test('recommendation follows the roadmap sheet rules', () => {
  assert.equal(certificationRecommendation({}), 'Obtener ISTQB Foundation');
  assert.equal(certificationRecommendation({ Foundation: 1 }), 'Priorizar CTAL-TA / CTAL-TM / CTAL-TAE según rol');
  assert.equal(certificationRecommendation({ Foundation: 1, 'Core Advanced': 1 }), 'Complementar con Cloud / IA / DevOps / Security');
  assert.equal(certificationRecommendation({ Foundation: 1, 'Core Advanced': 1, Extras: 1 }), 'Perfil referente / especialización por proyecto');
});

const COURSES = [
  { id: 'f', name: 'Fundación X', istqbCategory: 'Foundation', validityMonths: 12 },
  { id: 'a', name: 'Avanzado Y', istqbCategory: 'Core Advanced' },
  { id: 'e', name: 'Extra Z', istqbCategory: 'extras', noExpiry: true },
  { id: 'i', name: 'Interno', istqbCategory: '' },
];
const RECORDS = [
  { id: '1', talentId: 't1', talentName: 'Ana', courseId: 'f', status: 'Obtenida', obtainedDate: '2020-01-01' },
  { id: '2', talentId: 't1', talentName: 'Ana', courseId: 'a', status: 'Pendiente' },
  { id: '3', talentId: 't2', talentName: 'Beto', courseId: 'f', status: 'Obtenida' },
  { id: '4', talentId: 't2', talentName: 'Beto', courseId: 'e', status: 'Obtenida' },
];

test('matrix columns follow the category order and rows rank by obtained certifications', () => {
  const matrix = buildCertificationMatrix(RECORDS, COURSES, '2026-01-01');
  assert.deepEqual(matrix.columns.map((column) => [column.id, column.category]), [['f', 'Foundation'], ['a', 'Core Advanced'], ['e', 'Extras']]);
  assert.deepEqual(matrix.rows.map((row) => row.talentName), ['Beto', 'Ana']);
  const ana = matrix.rows[1];
  assert.equal(ana.cells.f.status, 'Caducada', 'expired certifications are flagged and not counted');
  assert.equal(ana.counts.total, 0);
  assert.equal(ana.counts.pending, 1);
  assert.equal(matrix.rows[0].level, 'Foundation');
  assert.equal(matrix.rows[0].recommendation, 'Priorizar CTAL-TA / CTAL-TM / CTAL-TAE según rol');
});

test('certification summary and strategy targets compare live counts with stored targets', () => {
  const summary = summarizeCertifications(RECORDS, COURSES);
  assert.equal(summary.people, 2);
  assert.equal(summary.obtained, 3);
  assert.equal(summary.pending, 1);
  assert.deepEqual(summary.byCategory.find((item) => item.category === 'Foundation'), { category: 'Foundation', obtained: 2, pending: 0 });
  const targets = strategyTargets({ categoryTargets: [{ category: 'Foundation', target: 5 }, { category: 'Seguridad', target: 2 }] }, summary);
  assert.deepEqual(targets.map((row) => [row.category, row.actual, row.target, row.gap]), [
    ['Foundation', 2, 5, -3], ['Core Advanced', 0, null, null], ['ISTQB Specialist', 0, null, null], ['Extras', 1, null, null], ['Seguridad', 0, 2, -2],
  ]);
  const shortfall = strategyTargets({ categoryTargets: [{ category: 'Foundation', target: 19 }] }, { byCategory: [{ category: 'Foundation', obtained: 15 }] });
  assert.equal(shortfall[0].gap, -4, 'gap is current minus target, so a shortfall is negative');
});

test('investment amounts multiply unit price by vouchers; plan year summary counts rows and hours', () => {
  const investment = investmentSummary([{ line: 'A', unitPrice: 200, vouchers: 4 }, { line: 'B', unitPrice: 180, vouchers: null }]);
  assert.deepEqual(investment.rows.map((row) => row.amount), [800, 0]);
  assert.equal(investment.total, 800);
  const plan = planYearSummary([{ talentId: 't1', startDate: '2026-02-01', estimatedHours: 10 }, { talentId: 't1', startDate: '2026-05-01', estimatedHours: 5.5 }, { talentId: 't2', startDate: '2025-01-01', estimatedHours: 3 }], 2026);
  assert.deepEqual(plan, { rows: 2, people: 1, estimatedHours: 15.5 });
});

test('certification and strategy forms validate required fields, years and numbers', async () => {
  const { CERTIFICATION_FORM_FIELDS, validateCertificationForm, validateStrategyForm } = await import('./training.js');
  assert.ok(CERTIFICATION_FORM_FIELDS.includes('renewalDate'));
  assert.ok(!CERTIFICATION_FORM_FIELDS.includes('obtainedYear'), 'the legacy year field is no longer editable');
  assert.deepEqual(Object.keys(validateCertificationForm({ talentId: '', courseId: '', renewalDate: '2026-02-30' })), ['talentId', 'courseId', 'renewalDate']);
  assert.deepEqual(validateCertificationForm({ talentId: 't', courseId: 'c', obtainedYear: '1999' }), {}, 'obtainedYear is ignored');
  assert.deepEqual(validateCertificationForm({ talentId: 't', courseId: 'c' }), {});
  assert.equal(validateCertificationForm({ talentId: 't', courseId: 'c', renewalDate: '2026-11-30' }).renewalDate, undefined);
  assert.equal(validateCertificationForm({ talentId: 't', courseId: 'c', renewalDate: '2026-02-30' }).renewalDate, 'La fecha de renovación debe ser válida (AAAA-MM-DD).');
  assert.equal(validateStrategyForm({ year: '2026' }, { usedYears: [2026] }).year, 'Ya existe una estrategia para ese año.');
  assert.deepEqual(Object.keys(validateStrategyForm({
    year: '2027',
    investmentLines: [{ line: '', unitPrice: '10' }, { line: 'B', vouchers: 'x' }],
    categoryTargets: [{ category: 'Foundation', target: '-1' }],
    businessCase: [{ concept: '', detail: '' }],
  })).sort(), ['categoryTargets.0.target', 'investmentLines.0.line', 'investmentLines.1.vouchers']);
});

test('the certification status placeholder explains that no status is selected', () => {
  assert.equal(CERTIFICATION_STATUS_PLACEHOLDER, 'Sin seleccionar');
  assert.notEqual(CERTIFICATION_STATUS_PLACEHOLDER, 'Obtenida');
});

test('certification filters match effective status, category and talent', () => {
  const course = { id: 'f', istqbCategory: 'Foundation', validityMonths: 12 };
  const record = { talentId: 't1', courseId: 'f', status: 'Obtenida', obtainedDate: '2026-01-01' };
  assert.equal(certificationMatchesFilters(record, course, { status: 'Obtenida', category: 'Foundation', talentId: 't1' }, '2026-02-01'), true);
  assert.equal(certificationMatchesFilters(record, course, { status: 'Pendiente' }, '2026-02-01'), false);
  assert.equal(certificationMatchesFilters(record, course, { category: 'Core Advanced' }, '2026-02-01'), false);
  assert.equal(certificationMatchesFilters(record, course, { talentId: 't2' }, '2026-02-01'), false);
  assert.equal(certificationMatchesFilters({ ...record, obtainedDate: '2020-01-01' }, course, { status: 'Caducada' }, '2026-01-01'), true);
});

test('strategy duplication takes the first free year after the original', () => {
  assert.equal(nextFreeStrategyYear([2026, 2027], 2027), 2028);
  assert.equal(nextFreeStrategyYear(['2027', 2028, 2029], 2027), 2030);
  assert.equal(nextFreeStrategyYear([2100], 2100), null);
  assert.equal(nextFreeStrategyYear([], undefined), 2000);
});

test('certified people counts each talent once and only with an effective "Obtenida" certification', async () => {
  const { countCertifiedPeople, pluralize, recordCountLabel } = await import('./training.js');
  const records = [
    { id: '1', talentId: 't1', courseId: 'f', status: 'Obtenida', obtainedDate: '2025-06-01' },
    { id: '2', talentId: 't1', courseId: 'e', status: 'Obtenida' },
    { id: '3', talentId: 't2', courseId: 'a', status: 'Pendiente' },
    { id: '4', talentId: 't3', courseId: 'f', status: 'Obtenida', obtainedDate: '2020-01-01' },
  ];
  assert.equal(countCertifiedPeople(records, COURSES, '2026-01-01'), 1, 'pending-only and expired-only talents are excluded');
  assert.equal(countCertifiedPeople([], COURSES, '2026-01-01'), 0);
  assert.equal(pluralize(1, 'persona certificada', 'personas certificadas'), '1 persona certificada');
  assert.equal(pluralize(0, 'talento', 'talentos'), '0 talentos');
  assert.equal(recordCountLabel(40, 40), '40 registros');
  assert.equal(recordCountLabel(12, 40), '12 de 40 registros');
  assert.equal(recordCountLabel(1, 1), '1 registro');
});

test('certification export repeats the on-screen counters, applied filters and both tables', async () => {
  const { buildCertificationExport, certificationExportFilename, certificationExportPdfDocument, certificationExportSheets } = await import('./training.js');
  const records = [...RECORDS, { id: '5', talentId: 't2', talentName: 'Beto', courseId: 'a', status: 'Pendiente', notes: 'Examen en marzo' }];
  const report = buildCertificationExport({
    records, totalCount: 9, courses: COURSES, today: '2026-01-01',
    filters: { query: ' fun ', status: '', category: 'Foundation', talentId: 't2', talentName: 'Beto Pérez' },
    now: new Date(2026, 0, 2, 9, 5),
  });
  assert.equal(report.title, 'Certificaciones por talento');
  assert.equal(report.generatedAt, '2026-01-02 09:05');
  assert.deepEqual(report.counters, [['Registros mostrados', '5 de 9'], ['Talentos', 2], ['Personas certificadas', 1], ['Certificaciones', 5]]);
  assert.deepEqual(report.filters, [['Búsqueda', 'fun'], ['Categoría', 'Foundation'], ['Talento', 'Beto Pérez']]);
  assert.deepEqual(report.summaryTable.headers, ['Nº', 'Talento', 'Foundation', 'Core Advanced', 'ISTQB Specialist', 'Extras', 'Pendientes', 'Total', 'Nivel actual']);
  assert.deepEqual(report.summaryTable.rows, [[1, 'Beto', 1, 0, 0, 1, 1, 2, 'Foundation'], [2, 'Ana', 0, 0, 0, 0, 1, 0, '—']]);
  assert.deepEqual(report.detailTable.headers, ['Talento', 'Certificación', 'Categoría', 'Estado', 'Fecha de obtención', 'Fecha de renovación', 'Notas']);
  assert.deepEqual(report.detailTable.rows.map((row) => [row[0], row[1], row[3]]), [
    ['Ana', 'Avanzado Y', 'Pendiente'], ['Ana', 'Fundación X', 'Caducada'], ['Beto', 'Avanzado Y', 'Pendiente'], ['Beto', 'Extra Z', 'Obtenida'], ['Beto', 'Fundación X', 'Obtenida'],
  ]);
  assert.deepEqual(report.detailTable.rows[2], ['Beto', 'Avanzado Y', 'Core Advanced', 'Pendiente', '', '', 'Examen en marzo']);
  const unfiltered = buildCertificationExport({ records, totalCount: 5, courses: COURSES, today: '2026-01-01' });
  assert.equal(unfiltered.counters[0][1], '5');
  assert.deepEqual(unfiltered.filters, []);
  const talentOnly = buildCertificationExport({ records, courses: COURSES, filters: { talentId: 't1' } });
  assert.deepEqual(talentOnly.filters, [['Talento', 'Ana']], 'the talent filter falls back to the record name');

  const [resumen, detalle] = certificationExportSheets(report);
  assert.equal(resumen.name, 'Resumen');
  assert.deepEqual(resumen.rows[0], ['Certificaciones por talento']);
  assert.ok(resumen.rows.some((row) => row[0] === 'Registros mostrados' && row[1] === '5 de 9'));
  assert.ok(resumen.rows.some((row) => row[0] === 'Talento' && row[1] === 'Beto Pérez'));
  assert.deepEqual(resumen.rows[resumen.boldRows[1]], report.summaryTable.headers);
  assert.equal(detalle.name, 'Detalle');
  assert.equal(detalle.rows.length, 6);
  const pdf = certificationExportPdfDocument(report);
  assert.deepEqual(pdf.blocks.map((block) => block.heading || block.type), ['kpis', 'Filtros aplicados', 'Resumen por talento', 'Detalle de certificaciones']);
  assert.deepEqual(pdf.blocks[0].items[0], ['Registros mostrados', '5 de 9']);
  assert.equal(pdf.blocks[1].type, 'filters');
  const selected = buildCertificationExport({ records, courses: COURSES, filters: { selection: '3 certificaciones' } });
  assert.deepEqual(selected.filters, [['Selección desde Informes', '3 certificaciones']]);
  assert.deepEqual(certificationExportPdfDocument(unfiltered).blocks[1], { type: 'filters', heading: 'Filtros aplicados', items: [] }, 'the filters box is always present');
  assert.equal(certificationExportFilename('2026-01-02', 'pdf'), 'certificaciones-por-talento-2026-01-02.pdf');
});

test('plan "Avance" tone: over 100 red, above 0 up to 100 green, 0 or empty gray', async () => {
  const { planProgressTone } = await import('./training.js');
  assert.equal(planProgressTone(175), 'over');
  assert.equal(planProgressTone(100.01), 'over');
  assert.equal(planProgressTone(100), 'progress');
  assert.equal(planProgressTone(1), 'progress');
  assert.equal(planProgressTone(0.5), 'progress', 'values between 0 and 1 already count as started');
  assert.equal(planProgressTone('75'), 'progress');
  assert.equal(planProgressTone(0), 'none');
  assert.equal(planProgressTone(-5), 'none');
  assert.equal(planProgressTone(null), 'none');
  assert.equal(planProgressTone(''), 'none');
  assert.equal(planProgressTone('abc'), 'none');
});

test('one effective expiry date per certification: pending renewal, else computed expiry', () => {
  const course = { validityMonths: 36 };
  assert.equal(certificationExpiryDate({ status: 'Obtenida', obtainedDate: '2024-01-10', renewalDate: '2026-12-20' }, course), '2026-12-20', 'renewal date wins');
  assert.equal(certificationExpiryDate({ status: 'Obtenida', obtainedDate: '2024-01-10' }, course), '2027-01-10', 'computed expiry');
  assert.equal(certificationExpiryDate({ obtainedDate: '2024-01-10' }, course), '2027-01-10', 'blank status is Obtenida');
  assert.equal(certificationExpiryDate({ status: 'Obtenida', obtainedDate: '2024-01-10', renewalDate: '2026-12-20', completedDate: '2026-12-01' }, course), '2027-01-10', 'completed renewal falls back');
  assert.equal(certificationExpiryDate({ status: 'Obtenida', obtainedDate: '2024-01-10' }, { noExpiry: true }), '', '"No expira"');
  assert.equal(certificationExpiryDate({ status: 'Obtenida', obtainedDate: '2024-01-10', renewalDate: '2026-12-20' }, { noExpiry: true }), '2026-12-20', 'an explicit renewal still counts');
  assert.equal(certificationExpiryDate({ status: 'Pendiente', renewalDate: '2026-12-20' }, course), '', 'pending certifications have no chip');
});
