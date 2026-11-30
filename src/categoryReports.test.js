import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  EMPTY_LABEL, countBy, filterDeliveryProjectsByPeriod, planRowYear, summarizeAgreementReport, summarizeInitiativeReport, summarizeOpportunityReport, summarizePeopleReport, summarizeProjectReport, summarizeServicesReport, summarizeTrainingReport,
} from './categoryReports.js';

// Synthetic data only.
test('countBy keeps the given order with zeros, then other labels by count, blanks last', () => {
  const rows = countBy([{ v: 'B' }, { v: 'X' }, { v: '' }, { v: 'X' }, { v: 'Y' }, { v: ['A', 'B'] }], (item) => item.v, { order: ['A', 'B', 'C'] });
  assert.deepEqual(rows, [
    { label: 'A', count: 1 }, { label: 'B', count: 2 }, { label: 'C', count: 0 },
    { label: 'X', count: 2 }, { label: 'Y', count: 1 }, { label: EMPTY_LABEL, count: 1 },
  ]);
  assert.deepEqual(countBy([{ v: 'A' }], (item) => item.v, { order: ['A', 'B'], keepEmpty: false }), [{ label: 'A', count: 1 }]);
});

test('initiative report counts stages of non-archived ones and categories of active ones', () => {
  const summary = summarizeInitiativeReport([
    { stage: 'pending', category: 'Cross-selling', priority: 'Alta', operationalStatus: 'active' },
    { stage: 'completed', category: 'Cross-selling', priority: 'Alta' },
    { stage: 'in_progress', category: '', priority: '', operationalStatus: 'paused' },
    { stage: 'pending', archivedAt: '2026-01-01', category: 'Otros' },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.active, 2);
  assert.equal(summary.completed, 1);
  assert.deepEqual(summary.byStage.map((row) => [row.label, row.count]), [['Pendiente', 1], ['En curso', 1], ['En seguimiento', 0], ['Completada', 1]]);
  assert.equal(summary.byCategory.find((row) => row.label === 'Cross-selling').count, 1);
  assert.equal(summary.byCategory.at(-1).label, EMPTY_LABEL);
  assert.deepEqual(summary.byPriority.map((row) => row.count), [1, 1, 0]);
  assert.deepEqual(summary.byStatus.map((row) => [row.label, row.count]), [['Activa', 1], ['Pausada', 1], ['Descartada', 0]]);
});

test('agreement report sums active agreements per client and lists the ones ending within the horizon', () => {
  const clients = [{ id: 'c1', name: 'Cliente Uno' }];
  const summary = summarizeAgreementReport([
    { id: 'AM-2', title: 'B', clientId: 'c1', amount: 100, endDate: '2026-12-01', status: 'active' },
    { id: 'AM-1', title: 'A', clientId: 'c1', amount: 50.5, endDate: '2026-11-20', status: 'active' },
    { id: 'AM-3', title: 'C', clientId: '', amount: 0, endDate: '2027-06-01', status: 'active' },
    { id: 'AM-4', title: 'D', clientId: 'c1', amount: 999, endDate: '2026-11-30', status: 'inactive' },
    { id: 'AM-5', title: 'E', clientId: '', amount: 10, endDate: '2026-10-01', status: 'active' },
  ], clients, '2026-11-17', { horizonDays: 30 });
  assert.equal(summary.active, 4);
  assert.equal(summary.amount, 160.5);
  assert.equal(summary.expired, 1);
  assert.deepEqual(summary.byClient.map((row) => [row.client, row.count, row.amount]), [['Cliente Uno', 2, 150.5], ['Sin cliente', 2, 10]]);
  assert.deepEqual(summary.upcoming.map((row) => [row.id, row.daysLeft]), [['AM-1', 3], ['AM-2', 14]]);
});

test('people report groups talents, buckets today availability and lists assignments ending soon', () => {
  const talents = [
    { id: 't1', primaryTowerName: 'Tower A', profiles: ['Funcional'] },
    { id: 't2', towerNames: ['Tower B'], profiles: ['Funcional', 'Automatización'] },
    { id: 't3', profiles: [] },
  ];
  const assignments = [
    { id: 'a1', talentId: 't1', talentName: 'Uno', clientName: 'Cliente', percentage: 100, endDate: '2026-11-30' },
    { id: 'a2', talentId: 't2', talentName: 'Dos', towerName: 'Tower B', percentage: 60, startDate: '2026-01-01', endDate: '2027-06-30' },
    { id: 'a3', talentId: 't3', talentName: 'Tres', percentage: 50, endDate: '2026-11-01' },
  ];
  const summary = summarizePeopleReport(talents, assignments, '2026-11-17', { horizonDays: 30 });
  assert.equal(summary.total, 3);
  assert.equal(summary.available, 2);
  assert.deepEqual(summary.byTower.map((row) => [row.label, row.count]), [['Tower A', 1], ['Tower B', 1], [EMPTY_LABEL, 1]]);
  assert.deepEqual(summary.byProfile.map((row) => [row.label, row.count]), [['Funcional', 2], ['No funcional', 0], ['Automatización', 1], ['IA', 0], [EMPTY_LABEL, 1]]);
  assert.deepEqual(summary.availability.map((row) => row.count), [1, 1, 0, 1]);
  assert.deepEqual(summary.endingSoon.map((row) => [row.id, row.project, row.daysLeft]), [['a1', 'Cliente', 13]]);
});

test('training report groups plan rows by status and year with hours', () => {
  assert.equal(planRowYear({ startDate: '', plannedEndDate: '2025-03-01' }), 2025);
  assert.equal(planRowYear({}), null);
  const summary = summarizeTrainingReport([
    { status: 'Completada', startDate: '2026-02-01', estimatedHours: 10, dedicatedHours: 12.5 },
    { status: 'En curso', startDate: '2026-05-01', estimatedHours: 4, dedicatedHours: null },
    { status: 'Pendiente', plannedEndDate: '2025-12-31', estimatedHours: '', dedicatedHours: 2 },
    { status: '' },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(summary.estimatedHours, 14);
  assert.equal(summary.dedicatedHours, 14.5);
  assert.deepEqual(summary.byStatus.map((row) => [row.label, row.count]), [['No iniciada', 0], ['En curso', 1], ['Completada', 1], ['Pendiente', 1], [EMPTY_LABEL, 1]]);
  assert.deepEqual(summary.byYear.map((row) => [row.label, row.rows, row.completed, row.estimatedHours]), [['2026', 2, 1, 14], ['2025', 1, 0, 0], ['Sin fecha', 1, 0, 0]]);
});

test('project report counts only delivery projects and exposes only delivery metrics', () => {
  const summary = summarizeProjectReport([
    { status: 'Planificado', naq: 'Alto', projectType: 'Nuevo desarrollo' },
    { status: 'En curso' },
    { status: 'En pausa' },
    { status: 'Cerrado' },
  ]);
  assert.deepEqual(summary, {
    projects: 4,
    openProjects: 3,
    byProjectStatus: [{ label: 'Planificado', count: 1 }, { label: 'En curso', count: 1 }, { label: 'En pausa', count: 1 }, { label: 'Cerrado', count: 1 }],
  });
});

test('project report year and month filters use delivery-project start dates only', () => {
  const deliveryProjects = [
    { id: 'jan', startDate: '2026-01-01' },
    { id: 'feb-end', startDate: '2026-02-28' },
    { id: 'mar', startDate: '2026-03-01' },
    { id: 'other-year', startDate: '2025-02-15' },
    { id: 'no-date' },
  ];
  assert.deepEqual(filterDeliveryProjectsByPeriod(deliveryProjects, 'all').map((item) => item.id), ['jan', 'feb-end', 'mar', 'other-year', 'no-date']);
  assert.deepEqual(filterDeliveryProjectsByPeriod(deliveryProjects, 2026).map((item) => item.id), ['jan', 'feb-end', 'mar']);
  assert.deepEqual(filterDeliveryProjectsByPeriod(deliveryProjects, 2026, '02').map((item) => item.id), ['feb-end']);
  assert.deepEqual(filterDeliveryProjectsByPeriod(deliveryProjects, 2026, '03').map((item) => item.id), ['mar']);
});

test('opportunity report excludes archived rows and counts open QE by the active CRM rules', () => {
  const summary = summarizeOpportunityReport([
    { opportunityType: 'tender', outcome: '', amount: '1000', qaPercent: 25 },
    { opportunityType: 'offer', outcome: 'won', amount: '500', qaPercent: 50 },
    { opportunityType: 'staffing', outcome: 'lost', amount: '900', qaPercent: 100 },
    { opportunityType: 'tender', outcome: '', amount: '999', qaPercent: 100, archivedAt: '2026-01-01' },
  ]);
  assert.equal(summary.active, 3);
  assert.equal(summary.outcomes.open, 1);
  assert.equal(summary.outcomes.won, 1);
  assert.equal(summary.outcomes.lost, 1);
  assert.equal(summary.pipelineQe, 250);
  assert.deepEqual(summary.byType.map((item) => [item.id, item.count]), [['tender', 1], ['offer', 1], ['staffing', 1], ['none', 0]]);
});

test('services report counts distinct links across every year and retains zero-link and inactive services', () => {
  const summary = summarizeServicesReport([
    { id: 'old', year: 2024, name: 'Automation', active: false },
    { id: 'current', year: 2026, name: 'Performance', active: true },
    { id: 'unused', year: 2027, name: 'Security', active: true },
  ], [
    { id: 'opp-1', services: [{ id: 'old' }, { id: 'old' }, { id: 'current' }] },
    { id: 'opp-2', serviceIds: ['old'], archivedAt: '2025-12-01T00:00:00.000Z' },
  ], [
    { id: 'naq-1', serviceIds: ['old', 'old', 'current'] },
  ], [
    { id: 'delivery-1', services: [{ id: 'current' }] },
  ]);
  assert.deepEqual({ services: summary.services, opportunityLinks: summary.opportunityLinks, projectLinks: summary.projectLinks, totalLinks: summary.totalLinks, linkedServices: summary.linkedServices }, {
    services: 3, opportunityLinks: 3, projectLinks: 3, totalLinks: 6, linkedServices: 2,
  });
  assert.deepEqual(summary.rows, [
    { id: 'unused', name: 'Security', year: 2027, opportunities: 0, projects: 0, total: 0 },
    { id: 'current', name: 'Performance', year: 2026, opportunities: 1, projects: 2, total: 3 },
    { id: 'old', name: 'Automation', year: 2024, opportunities: 2, projects: 1, total: 3 },
  ]);
});

test('services report origin filter changes summary and per-service rows consistently', () => {
  const services = [{ id: 's1', year: 2025, name: 'Service' }, { id: 's2', year: 2026, name: 'Unused' }];
  const input = [services, [{ serviceIds: ['s1', 's1'] }, { services: [{ id: 's1' }] }], [{ serviceIds: ['s1'] }], [{ serviceIds: ['s1', 's1'] }]];
  const opportunities = summarizeServicesReport(...input, 'opportunities');
  assert.deepEqual({ opportunityLinks: opportunities.opportunityLinks, projectLinks: opportunities.projectLinks, totalLinks: opportunities.totalLinks }, { opportunityLinks: 2, projectLinks: 0, totalLinks: 2 });
  assert.deepEqual(opportunities.rows.map(({ opportunities: count, projects, total }) => [count, projects, total]), [[0, 0, 0], [2, 0, 2]]);
  const projects = summarizeServicesReport(...input, 'projects');
  assert.deepEqual({ opportunityLinks: projects.opportunityLinks, projectLinks: projects.projectLinks, totalLinks: projects.totalLinks }, { opportunityLinks: 0, projectLinks: 2, totalLinks: 2 });
  assert.deepEqual(projects.rows.map(({ opportunities: count, projects: projectCount, total }) => [count, projectCount, total]), [[0, 0, 0], [0, 2, 2]]);
});

test('report metrics navigate through accessible controls with destination filters', () => {
  const categoryReports = readFileSync(new URL('./CategoryReports.jsx', import.meta.url), 'utf8');
  const projectReport = categoryReports.slice(categoryReports.indexOf('export function ProjectsReport('));
  const reports = readFileSync(new URL('./Reports.jsx', import.meta.url), 'utf8');
  const projectsPage = readFileSync(new URL('./ProjectsPage.jsx', import.meta.url), 'utf8');
  assert.match(categoryReports, /function Figures\([\s\S]*?<button type="button" className="report-figure-button"/);
  assert.match(categoryReports, /initiativeFilters: filters/);
  assert.match(categoryReports, /agreementFilters: filters/);
  assert.match(categoryReports, /peopleFilter: \{ tab, filter \}/);
  assert.match(categoryReports, /projectFilter: \{ tab, filter \}/);
  assert.match(categoryReports, /aria-label="Filtrar vínculos de servicios por origen"/);
  assert.match(categoryReports, /listArchivedOpportunities\(\)/);
  assert.match(categoryReports, /Se incluyen todos los ejercicios y los vínculos históricos/);
  assert.doesNotMatch(categoryReports, /Servicios inactivos/);
  assert.match(projectsPage, /serviceIds/);
  assert.match(projectsPage, /buildServiceOptions\(services/);
  assert.match(reports, /recordIds: opportunityIds\(items\)/);
  assert.match(reports, /recordIds: items\.map\(\(item\) => item\.id\)/);
  assert.match(reports, /initiativesWorkedIds/);
  assert.doesNotMatch(projectReport, /NAQ|portfolio|naqPortfolio/i);
  assert.match(projectReport, /createdAt: item\.startDate/);
  assert.match(projectReport, /availableYears\(\[startDateRecords\]/);
  assert.match(projectReport, /summarizeProjectReport\(deliveryRecords\)/);
  assert.match(projectReport, /filterDeliveryProjectsByPeriod\(delivery\.records, year, month\)/);
});
