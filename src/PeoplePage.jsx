import { useEffect, useRef, useState } from 'react';
import {
  anonymizeAdminTalent, createOperationRecord, listActivityCatalog, listOperationRecords, reorderTalents, updateOperationRecord,
} from './api.js';
import { toLocalIsoDate } from './calendar.js';
import { PEOPLE_TABS, TEAM_ABSENCE_URL, TEAM_ABSENCE_USERSCRIPT_PATH, TRAINING_TABS, VACATIONS_URL } from './navigation.js';
import {
  ACTIVITY_FORM_FIELDS, ASSIGNMENT_FORM_FIELDS, CAREER_LEVELS, COURSE_FORM_FIELDS, DEFAULT_PERFORMANCE_STATUS, PERFORMANCE_FORM_FIELDS, PERFORMANCE_STATUSES, TALENT_LEVEL_CATEGORIES, TALENT_ROLES,
  PLAN_FORM_FIELDS, PLAN_STATUS_DEFAULTS, SKILL_FORM_FIELDS, SKILL_LEVELS, TALENT_CATEGORIES, TALENT_FORM_FIELDS, TALENT_PROFILES,
  assignmentPeakTotals, buildActivityMatrix, composeTalentName, computeAvailability, configuredCareerLevels, filterRecords, groupPerformanceReviews, isAvailable, mergeOptions,
  overAllocatedTalents, performanceYears, safeExternalUrl, skillLevelLabel, syncPrimaryTower, talentAvailability, validateActivityForm, validateAssignmentForm,
  validateCourseForm, validatePerformanceCreateForm, validatePerformanceForm, validatePlanForm, validateSkillForm, validateTalentCreateForm,
} from './people.js';
import { loadPeopleTab, loadTrainingTab, savePeopleTab, saveTrainingTab } from './preferences.js';
import { moveColumnTo, orderByIds } from './tableState.js';
import {
  DateWithExpiry, DetailsDialog, RecordDialog, RecordPanel, SearchBox, TabStrip, formatDateTime, formatNumber, numberToInput, useCollection, useRecordActions as useSharedRecordActions,
} from './OperationsUi.jsx';
import { FieldError, FormField, useFieldErrors } from './FormField.jsx';
import ResizableDialog from './ResizableDialog.jsx';
import { formatCurrency } from './money.js';
import { ALL_YEARS, coursePlanDefaults, courseSelectOptions, filterPlanByYear, planProgressTone, planYearOptions, validityLabel } from './training.js';
import { ReportRecordFilter, TalentCertificationsPanel, TrainingStrategyPanel } from './TrainingPanels.jsx';
import RecordActions from './RecordActions.jsx';
import { findAssignmentNavigationTarget, trainingNavigationFilters } from './peopleNavigation.js';
import { ModuleScope, useModuleAccess, usePermissions } from './PermissionsContext.jsx';
import { PEOPLE_TAB_MODULES, filterTabsByModule } from './permissions.js';

const EYEBROW = 'PERSONAS';
const TALENT_CATEGORY_LABELS = { 'QA Tester': 'Analista de pruebas QA', 'QA Engineer': 'Ingeniero/a QA', 'QA Otros': 'Otros perfiles QA' };
const talentCategoryLabel = (value) => TALENT_CATEGORY_LABELS[value] || value || '';

/** Create/edit/delete wiring of one People panel (see useRecordActions in OperationsUi). */
const useRecordActions = (resource, options) => useSharedRecordActions(resource, { eyebrow: EYEBROW, ...options });

/**
 * "Personas": talents, competencies, the activity catalog by level, assignments, training and
 * performance reviews. Each tab loads its own data; talents, catalogs and masters feed the selects.
 */
export default function PeoplePage({ towers = [], lobs = [], clients = [], isAdministrator = false, onNotice, onUnauthorized, certificationTarget = null, onCertificationTargetHandled, trainingNavigation = null, peopleNavigation = null, onTabChange, onTrainingTabChange, onOpenCertifications, onOpenTrainingSection }) {
  const [tab, setTab] = useState(() => loadPeopleTab());
  const [trainingTab, setTrainingTab] = useState(() => loadTrainingTab());
  const [certificationFilter, setCertificationFilter] = useState(null);
  const [planFilter, setPlanFilter] = useState(null);
  const [catalogFilter, setCatalogFilter] = useState(null);
  const [talentListFilter, setTalentListFilter] = useState(null);
  const [assignmentFilter, setAssignmentFilter] = useState(null);
  const [assignmentTarget, setAssignmentTarget] = useState(null);
  const handledAssignmentTargets = useRef(new Set());
  const options = { onUnauthorized };
  // Personas, Formación and Evaluación de desempeño are separate permission modules: only the
  // sections the profile can view are listed and loaded (the server enforces the same rules).
  const { permissions, can } = usePermissions();
  const visibleTabs = permissions ? filterTabsByModule(PEOPLE_TABS, permissions, PEOPLE_TAB_MODULES) : PEOPLE_TABS;
  const allowed = (module, load) => () => (can(module, 'view') ? load() : Promise.resolve({ records: [] }));
  const talents = useCollection(() => listOperationRecords('talents'), options);
  const activities = useCollection(allowed('people', listActivityCatalog), options);
  const skills = useCollection(allowed('people', () => listOperationRecords('talent-skills')), options);
  const assignments = useCollection(allowed('people', () => listOperationRecords('assignments')), options);
  const courses = useCollection(() => (can('training', 'view') || can('people', 'view') ? listOperationRecords('training-catalog') : Promise.resolve({ records: [] })), options);
  const plan = useCollection(allowed('training', () => listOperationRecords('training-plan')), options);
  const reviews = useCollection(allowed('performance', () => listOperationRecords('performance-reviews')), options);
  const certifications = useCollection(allowed('training', () => listOperationRecords('talent-certifications')), options);
  const strategies = useCollection(allowed('training', () => listOperationRecords('training-strategies')), options);
  const selectTab = (id) => { setTab(id); savePeopleTab(id); onTabChange?.(id); };
  const selectTrainingTab = (id) => { setTrainingTab(id); saveTrainingTab(id); onTrainingTabChange?.(id); };
  // Strategy metrics navigate inside Formación with a ready-made filter.
  useEffect(() => {
    const target = trainingNavigation?.tab;
    if (!TRAINING_TABS.some((item) => item.id === target)) return;
    const filter = trainingNavigation.filter || {};
    setTab('training');
    savePeopleTab('training');
    setTrainingTab(target);
    saveTrainingTab(target);
    if (target === 'talentCertifications') setCertificationFilter({ ...filter });
    if (target === 'trainingPlan') setPlanFilter({ ...filter });
    if (target === 'trainingCatalog') setCatalogFilter({ ...filter });
  }, [trainingNavigation]);
  useEffect(() => {
    if (!peopleNavigation?.tab) return;
    setTab(peopleNavigation.tab);
    savePeopleTab(peopleNavigation.tab);
    if (peopleNavigation.tab === 'talentList') setTalentListFilter(peopleNavigation.filter || {});
    if (peopleNavigation.tab === 'assignments') setAssignmentFilter(peopleNavigation.filter || {});
    if (peopleNavigation.tab === 'training') {
      const subtab = peopleNavigation.trainingTab || 'trainingPlan';
      setTrainingTab(subtab);
      saveTrainingTab(subtab);
      // Informes > Formación cards filter both panels to the exact rows behind the card.
      const { planFilter: nextPlanFilter, certificationFilter: nextCertificationFilter } = trainingNavigationFilters(subtab, peopleNavigation.filter || {});
      if (nextPlanFilter) setPlanFilter(nextPlanFilter);
      if (nextCertificationFilter) setCertificationFilter(nextCertificationFilter);
    }
  }, [peopleNavigation]);
  useEffect(() => {
    const targetId = peopleNavigation?.assignmentTargetId;
    if (!targetId || assignments.loading || assignments.error) return;
    const key = `${peopleNavigation.seq ?? ''}:${targetId}`;
    if (handledAssignmentTargets.current.has(key)) return;
    handledAssignmentTargets.current.add(key);
    const record = findAssignmentNavigationTarget(assignments.records, targetId);
    if (record) setAssignmentTarget({ key, record });
  }, [peopleNavigation, assignments.records, assignments.loading, assignments.error]);
  // Talent names appear in every other table, so a talent change reloads them too.
  const reloadTalents = () => { talents.reload(); skills.reload(); assignments.reload(); plan.reload(); reviews.reload(); certifications.reload(); };
  const reloadActivities = () => { activities.reload(); skills.reload(); };
  const shared = { onNotice, talents: talents.records };

  // A remembered tab the profile cannot view falls back to the first visible one.
  const activeTab = visibleTabs.some((item) => item.id === tab) ? tab : visibleTabs[0]?.id;
  if (!activeTab) return <p className="empty-state">Tu perfil no tiene acceso a ninguna sección de Personas.</p>;
  return <TabStrip tabs={visibleTabs} active={activeTab} onSelect={selectTab} label="Personas">
    <ModuleScope module={PEOPLE_TAB_MODULES[activeTab]}>
    {activeTab === 'talentList' && <TalentsPanel collection={talents} reload={reloadTalents} towers={towers} lobs={lobs} skills={skills.records} assignments={assignments.records} plan={plan.records} reviews={reviews.records} certifications={certifications.records} reportFilter={talentListFilter} canAnonymize={isAdministrator && can('users', 'delete')} {...shared} />}
    {activeTab === 'talentSkills' && <SkillsPanel collection={skills} activities={activities.records} {...shared} />}
    {activeTab === 'activityCatalog' && <ActivityMatrixPanel collection={activities} reload={reloadActivities} onNotice={onNotice} />}
    {activeTab === 'assignments' && <AssignmentsPanel collection={assignments} towers={towers} lobs={lobs} clients={clients} reportFilter={assignmentFilter} assignmentTarget={assignmentTarget} onAssignmentTargetHandled={(key) => setAssignmentTarget((current) => current?.key === key ? null : current)} {...shared} />}
    {activeTab === 'training' && <TabStrip tabs={TRAINING_TABS} active={trainingTab} onSelect={selectTrainingTab} label="Formación" className="ops-subtabs">
      {trainingTab === 'trainingCatalog' && <TrainingCatalogPanel collection={courses} reloadPlan={() => { plan.reload(); certifications.reload(); }} onNotice={onNotice} filter={catalogFilter} />}
      {trainingTab === 'trainingPlan' && <TrainingPlanPanel collection={plan} courses={courses.records} filter={planFilter} {...shared} />}
      {trainingTab === 'talentCertifications' && <TalentCertificationsPanel collection={certifications} courses={courses.records} eyebrow={EYEBROW} certificationTarget={certificationTarget} onCertificationTargetHandled={onCertificationTargetHandled} filter={certificationFilter} {...shared} />}
      {trainingTab === 'trainingStrategy' && <TrainingStrategyPanel collection={strategies} certifications={certifications.records} courses={courses.records} plan={plan.records} eyebrow={EYEBROW} onNotice={onNotice} onOpenCertifications={onOpenCertifications} onOpenTrainingSection={onOpenTrainingSection} />}
    </TabStrip>}
    {activeTab === 'performanceReview' && <PerformanceReviewPanel collection={reviews} {...shared} />}
    {activeTab === 'vacations' && <VacationsPanel onNotice={onNotice} />}
    </ModuleScope>
  </TabStrip>;
}

/** Options of a master list: active records plus the ones already selected (even if inactive). */
const masterOptions = (records, selected, label = (item) => item.name) => {
  const keep = new Set([selected].flat().filter(Boolean));
  return records.filter((item) => item.active !== false || keep.has(item.id)).map((item) => ({ value: item.id, label: label(item), active: item.active }));
};

/** "Tower - Responsable" label of a tower option. */
const towerLabel = (tower) => `${tower.name} - ${tower.responsibleName || 'Sin responsable'}`;

const talentOptions = (talents) => talents.map((talent) => ({ value: talent.id, label: talent.name }));

function AvailabilityPill({ value }) {
  const tone = value >= 1 ? 'green' : 'orange';
  return <span className={`status-pill ${tone}`}>{formatNumber(value, { suffix: ' %' })}</span>;
}

function TalentsPanel({ collection, reload, towers, lobs, skills = [], assignments = [], plan = [], reviews = [], certifications = [], reportFilter = null, onNotice, canAnonymize = false }) {
  const [query, setQuery] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [profileFilter, setProfileFilter] = useState('');
  const [towerFilter, setTowerFilter] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState('');
  const [detail, setDetail] = useState(null);
  // Optimistic manual order while the reorder request runs; dropped once the list reloads.
  const [manualOrder, setManualOrder] = useState(null);
  useEffect(() => { setManualOrder(null); }, [collection.records]);
  const actions = useRecordActions('talents', { reload, onNotice, describe: (row) => row.name, noun: 'el talento' });
  useEffect(() => {
    if (!reportFilter) return;
    setOnlyAvailable(Boolean(reportFilter.availableOnly));
    setProfileFilter(reportFilter.profile || '');
    setTowerFilter(reportFilter.tower || '');
    setAvailabilityFilter(reportFilter.availability || '');
  }, [reportFilter]);
  useEffect(() => {
    if (!reportFilter?.talentId) return;
    const linkedTalent = collection.records.find((row) => row.id === reportFilter.talentId);
    if (linkedTalent) setDetail(linkedTalent);
  }, [reportFilter?.talentId, collection.records]);
  const availability = computeAvailability(assignments, toLocalIsoDate(new Date()));
  const availabilityOf = (row) => talentAvailability(availability, row.id);
  const ordered = manualOrder ? orderByIds(collection.records, manualOrder) : collection.records;
  const towerById = new Map(towers.map((tower) => [tower.id, tower]));
  const rows = filterRecords(ordered, query, ['name', 'firstName', 'lastName', 'secondLastName', 'location', (row) => talentCategoryLabel(row.category), 'profiles', 'levelCategory', 'role', 'lobNames', (row) => (row.towerIds || []).map((id) => towerById.get(id) ? towerLabel(towerById.get(id)) : id).join(' '), (row) => towerById.get(row.primaryTowerId) ? towerLabel(towerById.get(row.primaryTowerId)) : row.primaryTowerName])
    .filter((row) => !reportFilter?.talentId || row.id === reportFilter.talentId)
    .filter((row) => !onlyAvailable || isAvailable(availabilityOf(row)))
    .filter((row) => !profileFilter || (profileFilter === 'none' ? !(row.profiles || []).length : (row.profiles || []).includes(profileFilter)))
    .filter((row) => !towerFilter || (towerFilter === 'none' ? !(row.primaryTowerName || row.towerNames?.[0]) : row.primaryTowerName === towerFilter || (!row.primaryTowerName && row.towerNames?.[0] === towerFilter)))
    .filter((row) => !availabilityFilter || (availabilityFilter === 'none' ? availabilityOf(row) < 1
      : availabilityFilter === 'low' ? availabilityOf(row) >= 1 && availabilityOf(row) < 50
        : availabilityFilter === 'medium' ? availabilityOf(row) >= 50 && availabilityOf(row) < 100
          : availabilityFilter === 'full' ? availabilityOf(row) >= 100 : true));
  const editing = actions.editing;
  const anonymize = canAnonymize ? async (row) => {
    const confirmed = window.confirm(`¿Anonimizar definitivamente a ${row.name}? Se borrarán sus datos personales de la ficha y referencias identificativas de sus registros vinculados. Si tiene una cuenta asociada, se desactivará y se cerrarán sus sesiones. La acción no se puede deshacer.`);
    if (!confirmed) return;
    try {
      await anonymizeAdminTalent(row.id);
      reload();
      onNotice?.('Se anonimizaron la persona y sus datos vinculados.');
    } catch (err) {
      onNotice?.(err?.message || 'No se pudo anonimizar la persona.', 'error');
    }
  } : null;

  const moveRow = async (sourceId, targetId) => {
    const ids = moveColumnTo(ordered.map((row) => row.id), sourceId, targetId);
    setManualOrder(ids);
    try {
      await reorderTalents(ids);
      collection.reload();
      onNotice?.('Se guardó el nuevo orden de personas.');
    } catch (err) {
      setManualOrder(null);
      onNotice(err?.message || 'No se pudo guardar el nuevo orden.', 'error');
    }
  };

  // Selecting towers keeps the main tower consistent and adds the LoB each new tower belongs to.
  const onTowersChange = (towerIds, values) => {
    const added = towerIds.filter((id) => !(values.towerIds || []).includes(id));
    const towerLobs = added.map((id) => towerById.get(id)?.lobId).filter(Boolean);
    return { primaryTowerId: syncPrimaryTower(towerIds, values.primaryTowerId), lobIds: [...new Set([...(values.lobIds || []), ...towerLobs])] };
  };
  const listCell = (names) => (names?.length ? names.join(', ') : '—');
  const masterFields = [
    { id: 'profileHeading', label: 'Perfil y ubicación', type: 'heading' },
    { id: 'location', label: 'Ubicación' },
    { id: 'category', label: 'Categoría', type: 'select', options: TALENT_CATEGORIES.map((value) => ({ value, label: talentCategoryLabel(value) })), placeholder: 'Sin categoría' },
    { id: 'profiles', label: 'Perfil', type: 'multiselect', options: TALENT_PROFILES.map((profile) => ({ value: profile, label: profile })), hint: 'Puedes marcar varios perfiles.' },
    { id: 'levelCategory', label: 'Nivel - Categoria', type: 'select', options: TALENT_LEVEL_CATEGORIES, placeholder: 'Sin nivel - categoría' },
    { id: 'role', label: 'Rol', type: 'select', options: TALENT_ROLES, placeholder: 'Sin rol' },
    { id: 'organizationHeading', label: 'Organización', type: 'heading' },
    { id: 'towerIds', label: 'Towers', type: 'multiselect', options: masterOptions(towers, editing?.towerIds, towerLabel), onChange: onTowersChange,
      hint: 'Tower - Responsable. Al añadir una tower se añade también su LoB.' },
    { id: 'lobIds', label: 'LoBs', type: 'multiselect', options: masterOptions(lobs, editing?.lobIds) },
    { id: 'primaryTowerId', label: 'Tower principal', type: 'select', required: true, wide: true, placeholder: 'Selecciona la Tower principal',
      visible: (values) => (values.towerIds || []).length > 0,
      options: (values) => (values.towerIds || []).map((id) => ({ value: id, label: towerById.get(id) ? towerLabel(towerById.get(id)) : id })),
      hint: 'Tower responsable de la cargabilidad del talento; debe ser una de sus towers.' },
  ];
  // Create asks for first name, first surname and second surname; the stored name is composed from them.
  const nameFields = [
    { id: 'firstName', label: 'Nombre', required: true },
    { id: 'lastName', label: 'Primer apellido', required: true },
    { id: 'secondLastName', label: 'Segundo apellido' },
  ];
  const initialValues = editing?.id
    ? { firstName: editing.firstName || '', lastName: editing.lastName || '', secondLastName: editing.secondLastName || '', location: editing.location || '', category: editing.category || '', profiles: editing.profiles || [],
        levelCategory: editing.levelCategory || '', role: editing.role || '', lobIds: editing.lobIds || [], towerIds: editing.towerIds || [], primaryTowerId: editing.primaryTowerId || '' }
    : { firstName: '', lastName: '', secondLastName: '', name: '', location: '', category: '', profiles: [],
        levelCategory: '', role: '', lobIds: [], towerIds: [], primaryTowerId: '' };
  return <>
    <RecordPanel title="Personas" description="Talentos del equipo QE. Pulsa una fila para editar su ficha. Arrastra el asa ⠿ (o Alt + flecha arriba/abajo) para cambiar el orden. Un talento con competencias, asignaciones, plan de formación, certificaciones u objetivos de desempeño no se puede eliminar." tableId="people-talents"
      columns={[
        { id: 'index', label: 'Nº', sortable: false, pinnedFirst: true, value: () => '', render: (_row, index) => index + 1, cellClassName: 'ops-index' },
        { id: 'firstName', label: 'Nombre', value: (row) => row.firstName || row.name },
        { id: 'lastName', label: 'Primer apellido', value: (row) => row.lastName },
        { id: 'secondLastName', label: 'Segundo apellido', value: (row) => row.secondLastName },
        { id: 'location', label: 'Ubicación', value: (row) => row.location },
        { id: 'category', label: 'Categoría', value: (row) => talentCategoryLabel(row.category), render: (row) => talentCategoryLabel(row.category) },
        { id: 'profiles', label: 'Perfil', value: (row) => (row.profiles || []).join(', '), render: (row) => listCell(row.profiles), cellClassName: 'ops-wrap' },
        { id: 'levelCategory', label: 'Nivel - Categoria', value: (row) => row.levelCategory },
        { id: 'role', label: 'Rol', value: (row) => row.role },
        { id: 'availability', label: 'Disponibilidad', type: 'number', value: (row) => availabilityOf(row), render: (row) => <AvailabilityPill value={availabilityOf(row)} /> },
        { id: 'lobNames', label: 'LoBs', value: (row) => (row.lobNames || []).join(', '), render: (row) => listCell(row.lobNames), cellClassName: 'ops-wrap' },
        { id: 'towerNames', label: 'Towers', value: (row) => (row.towerIds || []).map((id) => towerById.get(id) ? towerLabel(towerById.get(id)) : (row.towerNames || []).find((name) => name === id) || id).join(', '), render: (row) => listCell((row.towerIds || []).map((id) => towerById.get(id) ? towerLabel(towerById.get(id)) : (row.towerNames || []).find((name) => name === id) || id)), cellClassName: 'ops-wrap' },
        { id: 'primaryTowerName', label: 'Tower principal', value: (row) => towerById.get(row.primaryTowerId) ? towerLabel(towerById.get(row.primaryTowerId)) : row.primaryTowerName, render: (row) => towerById.get(row.primaryTowerId) ? towerLabel(towerById.get(row.primaryTowerId)) : row.primaryTowerName },
      ]}
      rows={rows} totalCount={collection.records.length} query={query} onQueryChange={setQuery} searchLabel="Buscar talentos" onAnonymize={anonymize}
      createLabel="Crear talento" onCreate={() => actions.setEditing({})} onEdit={actions.setEditing} onDelete={actions.remove} onDetails={setDetail}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar ${row.name}`}
      rowReorder={{ onMove: moveRow, label: (row) => row.name }}
      emptyMessage="Todavía no hay talentos." loading={collection.loading} error={collection.error} onRetry={collection.reload}>
      <div className="ops-filters" role="group" aria-label="Filtros del listado">
        <label className="ops-check ops-filter-check"><input type="checkbox" checked={onlyAvailable} onChange={(event) => setOnlyAvailable(event.target.checked)} /> Disponible</label>
        <span className="field-hint">Disponibilidad hoy entre 1 % y 100 % (100 % menos las asignaciones vigentes).</span>
        <label className="filter-select ops-filter-select"><span>Perfil</span><select value={profileFilter} onChange={(event) => setProfileFilter(event.target.value)}><option value="">Todos</option>{TALENT_PROFILES.map((profile) => <option key={profile} value={profile}>{profile}</option>)}</select></label>
      </div>
    </RecordPanel>
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar talento' : 'Crear talento'} className="talent-dialog"
      fields={[...nameFields, ...masterFields]}
      initialValues={initialValues}
       validate={validateTalentCreateForm}
       formFields={TALENT_FORM_FIELDS}
      toPayload={(values) => ({
         name: composeTalentName(values), firstName: values.firstName || '', lastName: values.lastName || '', secondLastName: values.secondLastName || '',
         location: values.location || '', category: values.category || '', profiles: values.profiles || [], levelCategory: values.levelCategory || '', role: values.role || '',
        lobIds: values.lobIds || [], towerIds: values.towerIds || [], primaryTowerId: values.primaryTowerId || '',
      })}
      onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
    {detail && <TalentDetailsDialog talent={detail} skills={skills} assignments={assignments} plan={plan} reviews={reviews} certifications={certifications} availability={availabilityOf(detail)} onClose={() => setDetail(null)} />}
  </>;
}

/** Read-only "Personas" detail: the talent plus what hangs from it in the other tabs. */
function TalentDetailsDialog({ talent, skills = [], assignments = [], plan = [], reviews = [], certifications = [], availability, onClose }) {
  const talentCertifications = certifications.filter((item) => item.talentId === talent.id);
  const talentSkills = skills.filter((item) => item.talentId === talent.id);
  const talentAssignments = assignments.filter((item) => item.talentId === talent.id);
  const talentPlan = plan.filter((item) => item.talentId === talent.id);
  const talentReviews = reviews.filter((item) => item.talentId === talent.id);
  const assignedPercentage = assignmentPeakTotals(talentAssignments).get(talent.id) || 0;
  return <DetailsDialog eyebrow={EYEBROW} title={talent.name} onClose={onClose} rows={[
    { label: 'ID', value: talent.id },
    { label: 'Nombre', value: talent.firstName || talent.name },
    { label: 'Primer apellido', value: talent.lastName },
    { label: 'Segundo apellido', value: talent.secondLastName },
    { label: 'Ubicación', value: talent.location },
    { label: 'Categoría', value: talentCategoryLabel(talent.category) },
    { label: 'Perfil', value: (talent.profiles || []).join(', ') },
    { label: 'Nivel - Categoria', value: talent.levelCategory },
    { label: 'Rol', value: talent.role },
    { label: 'LoBs', value: (talent.lobNames || []).join(', ') },
    { label: 'Towers', value: (talent.towerNames || []).join(', ') },
    { label: 'Tower principal', value: talent.primaryTowerName },
    { label: 'Disponibilidad hoy', value: formatNumber(availability, { suffix: ' %' }) },
    { label: 'Competencias registradas', value: talentSkills.length },
    { label: 'Asignaciones', value: talentAssignments.length ? `${talentAssignments.length} · ${formatNumber(assignedPercentage, { suffix: ' %' })}` : 0 },
    { label: 'Plan de formación', value: talentPlan.length },
    { label: 'Certificaciones', value: talentCertifications.length ? talentCertifications.map((item) => `${item.courseName} (${item.status})`).join(', ') : 0 },
    { label: 'Objetivos de evaluación de desempeño', value: talentReviews.length },
    { label: 'Creado', value: formatDateTime(talent.createdAt) },
    { label: 'Actualizado', value: formatDateTime(talent.updatedAt) },
  ]} />;
}

const SKILL_LEVEL_OPTIONS = SKILL_LEVELS.map((level) => ({ value: String(level.value), label: level.label }));
const levelSortValue = (value) => (value === null || value === undefined ? null : Number(value));

function SkillsPanel({ collection, activities, talents, onNotice }) {
  const [query, setQuery] = useState('');
  const actions = useRecordActions('talent-skills', { reload: collection.reload, onNotice, describe: (row) => `${row.talentName} · ${row.activityName}`, noun: 'la competencia' });
  const rows = filterRecords(collection.records, query, ['talentName', 'activityName', 'activityCategory', 'certificate', 'comment', 'careerLevel']);
  const activityById = new Map(activities.map((activity) => [activity.id, activity]));
  const editing = actions.editing;
  // "Nivel" offers the levels the activity configures; a stored level of the same activity stays
  // selectable so legacy rows can still be edited without changing it.
  const careerLevelOptions = (values) => {
    const levels = configuredCareerLevels(activityById.get(values.activityId));
    const keep = editing?.id && values.activityId === editing.activityId && editing.careerLevel && !levels.includes(editing.careerLevel) ? [editing.careerLevel] : [];
    return CAREER_LEVELS.filter((level) => levels.includes(level) || keep.includes(level));
  };
  return <>
      <RecordPanel title="Competencias por talento" description="Nivel actual y objetivo de cada persona en las actividades del catálogo. Pulsa una fila para editarla. «Nivel» es el nivel de carrera (L1–L7) de la persona en el catálogo de actividades." tableId="people-skills"
      columns={[
        { id: 'talentName', label: 'Persona', value: (row) => row.talentName },
        { id: 'activityName', label: 'Actividad (competencia)', value: (row) => row.activityName },
        { id: 'activityCategory', label: 'Competencia - Categoría', value: (row) => row.activityCategory },
        { id: 'currentLevel', label: 'Nivel actual', type: 'number', value: (row) => levelSortValue(row.currentLevel), render: (row) => skillLevelLabel(row.currentLevel) || '—' },
        { id: 'targetLevel', label: 'Nivel objetivo', type: 'number', value: (row) => levelSortValue(row.targetLevel), render: (row) => skillLevelLabel(row.targetLevel) || '—' },
        { id: 'certificate', label: 'Certificado', value: (row) => row.certificate },
        { id: 'comment', label: 'Comentario', value: (row) => row.comment, cellClassName: 'ops-wrap' },
        { id: 'careerLevel', label: 'Nivel', value: (row) => row.careerLevel },
      ]}
      rows={rows} totalCount={collection.records.length} query={query} onQueryChange={setQuery} searchLabel="Buscar competencias"
      createLabel="Nueva competencia" onCreate={() => actions.setEditing({})} onEdit={actions.setEditing} onDelete={actions.remove}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar competencia de ${row.talentName}`}
      emptyMessage="Todavía no hay competencias registradas." loading={collection.loading} error={collection.error} onRetry={collection.reload} />
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar competencia' : 'Nueva competencia'}
      fields={[
        { id: 'talentId', label: 'Persona', type: 'select', required: true, wide: true, placeholder: 'Selecciona una persona', options: talentOptions(talents) },
        { id: 'activityId', label: 'Actividad (competencia)', type: 'select', required: true, wide: true, placeholder: 'Selecciona una actividad', options: activities.map((activity) => ({ value: activity.id, label: activity.name })),
          // A level the new activity does not configure is cleared.
          onChange: (value, values) => (values.careerLevel && !careerLevelOptions({ ...values, activityId: value }).includes(values.careerLevel) ? { careerLevel: '' } : {}) },
        { id: 'activityCategory', label: 'Competencia - Categoría', type: 'readonly', wide: true, compute: (values) => activityById.get(values.activityId)?.category, hint: 'Se completa desde el catálogo de actividades.' },
        { id: 'currentLevel', label: 'Nivel actual', type: 'select', required: true, options: SKILL_LEVEL_OPTIONS },
        { id: 'targetLevel', label: 'Nivel objetivo', type: 'select', options: SKILL_LEVEL_OPTIONS },
        { id: 'careerLevel', label: 'Nivel', type: 'select', options: careerLevelOptions, placeholder: 'Sin nivel',
          hint: 'Nivel de carrera (L1–L7). Solo los niveles configurados para la actividad en el catálogo.' },
        { id: 'certificate', label: 'Certificado', hint: 'Opcional. Nombre del certificado.' },
        { id: 'comment', label: 'Comentario', type: 'textarea', wide: true },
      ]}
      initialValues={{
        talentId: editing.talentId || '', activityId: editing.activityId || '', currentLevel: editing.currentLevel ? String(editing.currentLevel) : '',
        targetLevel: editing.targetLevel ? String(editing.targetLevel) : '', careerLevel: editing.careerLevel || '', certificate: editing.certificate || '', comment: editing.comment || '',
      }}
      validate={(values) => validateSkillForm(values, { allowedCareerLevels: careerLevelOptions(values) })} formFields={SKILL_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
  </>;
}

function MatrixCell({ cell }) {
  if (cell.kind === 'none') return <span className="ops-matrix-cell none" role="img" aria-label="No aplica">·</span>;
  if (cell.kind === 'text') return <span className="ops-matrix-cell text">{cell.label}</span>;
  return <span className={`ops-matrix-cell ${cell.kind}`} role="img" aria-label={cell.label} title={cell.label}>{cell.symbol}</span>;
}

const MATRIX_SUGGESTIONS = ['✅', '⚪'];

function ActivityMatrixPanel({ collection, reload, onNotice }) {
  const access = useModuleAccess();
  const [query, setQuery] = useState('');
  const actions = useRecordActions('activity-catalog', { reload, onNotice, describe: (row) => row.name, noun: 'la actividad' });
  const byId = new Map(collection.records.map((activity) => [activity.id, activity]));
  const matrix = buildActivityMatrix(collection.records);
  const rows = filterRecords(matrix, query, ['id', 'name', 'category', (row) => row.cells.map((cell) => cell.label).join(' ')]);
  const editing = actions.editing;
  const categories = mergeOptions([], collection.records.map((activity) => activity.category));
  return <section className="secondary-panel">
      <div className="secondary-panel-heading"><div><h2>Catálogo de actividades por niveles</h2><p>Actividades esperadas en cada nivel de carrera. Pulsa una fila para editarla. Una actividad usada en «Competencias por talento» no se puede eliminar.</p></div><span className="record-count">{rows.length} actividades</span></div>
    <div className="ops-toolbar">
      <SearchBox value={query} onChange={setQuery} label="Buscar actividades" />
      {access.canEdit && <button type="button" className="button button-primary" onClick={() => actions.setEditing({})}>+ Nueva actividad</button>}
    </div>
    <ul className="ops-legend ops-legend-row" aria-label="Leyenda">
      <li><span className="ops-matrix-cell required" aria-hidden="true">✅</span> Requerido</li>
      <li><span className="ops-matrix-cell optional" aria-hidden="true">⚪</span> Opcional</li>
      <li><span className="ops-matrix-cell none" aria-hidden="true">·</span> No aplica</li>
      <li><span className="ops-matrix-cell text" aria-hidden="true">Texto</span> Rol específico en ese nivel</li>
    </ul>
    <div className="table-wrap ops-table-wrap">
      {collection.loading
        ? <p className="empty-state" role="status">Cargando…</p>
        : collection.error
          ? <div className="board-state"><p>{collection.error}</p><button type="button" className="button button-secondary" onClick={collection.reload}>Reintentar</button></div>
          : <table className="data-table secondary-table ops-matrix">
            <caption className="sr-only">Catálogo de actividades por nivel de carrera L1 a L7</caption>
            <thead><tr><th scope="col">ID</th><th scope="col">Actividad (competencia)</th><th scope="col">Competencia - Categoría</th>{CAREER_LEVELS.map((level) => <th key={level} scope="col" className="ops-matrix-level">{level}</th>)}<th scope="col" className="actions-header">Acciones</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.id} className="row-clickable" tabIndex={0} aria-label={`Editar ${row.name}`}
              onClick={(event) => { if (!event.target.closest('button, a, input, select, textarea, label')) actions.setEditing(byId.get(row.id)); }}
              onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); actions.setEditing(byId.get(row.id)); } }}><td>{row.id}</td><th scope="row">{row.name}</th><td>{row.category || '—'}</td>{row.cells.map((cell) => <td key={cell.level} className="ops-matrix-level"><MatrixCell cell={cell} /></td>)}
              <td className="master-actions"><button type="button" className="button button-secondary" onClick={() => actions.setEditing(byId.get(row.id))} aria-label={`${access.canEdit ? 'Editar' : 'Ver'} ${row.name}`}>{access.canEdit ? 'Editar' : 'Ver'}</button>{access.canDelete && <button type="button" className="button button-secondary button-danger" onClick={() => actions.remove(byId.get(row.id))} aria-label={`Eliminar ${row.name}`}>Eliminar</button>}</td></tr>)}</tbody>
          </table>}
      {!collection.loading && !collection.error && rows.length === 0 && <p className="empty-state">{query.trim() ? 'No hay actividades que coincidan con la búsqueda.' : 'El catálogo de actividades está vacío.'}</p>}
    </div>
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar actividad' : 'Nueva actividad'}
      fields={[
        { id: 'name', label: 'Actividad (competencia)', required: true, wide: true },
        { id: 'category', label: 'Competencia - Categoría', type: 'combo', wide: true, options: categories },
        { id: 'levelsHeading', label: 'Niveles de carrera: ✅ requerido · ⚪ opcional · texto = rol específico · vacío = no aplica', type: 'heading' },
        ...CAREER_LEVELS.map((level) => ({ id: level.toLowerCase(), label: level, type: 'combo', options: MATRIX_SUGGESTIONS })),
      ]}
      initialValues={{
        name: editing.name || '', category: editing.category || '',
        ...Object.fromEntries(CAREER_LEVELS.map((level) => [level.toLowerCase(), editing.levels?.[level] || ''])),
      }}
      validate={validateActivityForm} formFields={ACTIVITY_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
  </section>;
}

function AssignmentsPanel({ collection, talents, towers, lobs, clients, reportFilter = null, assignmentTarget = null, onAssignmentTargetHandled, onNotice }) {
  const [query, setQuery] = useState('');
  const actions = useRecordActions('assignments', { reload: collection.reload, onNotice, describe: (row) => `${row.talentName} · ${formatNumber(row.percentage, { suffix: ' %' })}`, noun: 'la asignación' });
  const totals = assignmentPeakTotals(collection.records);
  const overAllocated = overAllocatedTalents(collection.records);
  const rows = filterRecords(collection.records, query, ['talentName', 'towerName', 'lobName', 'clientName', 'startDate', 'endDate'])
    .filter((row) => !Array.isArray(reportFilter?.recordIds) || reportFilter.recordIds.includes(row.id));
  const editing = actions.editing;
  const today = toLocalIsoDate(new Date());
  useEffect(() => {
    if (!assignmentTarget) return;
    actions.setEditing(assignmentTarget.record);
    onAssignmentTargetHandled?.(assignmentTarget.key);
  }, [assignmentTarget]);
  // "Finalizar asignacion" is only offered once the end date has been reached; reopening clears the marker.
  const toggleCompletion = async (row) => {
    const finishing = !row.completedDate;
    const question = finishing
      ? `¿Finalizar la asignación de ${row.talentName}? El evento «Fin de asignación» se marcará como completado.`
      : `¿Reabrir la asignación de ${row.talentName}? El evento volverá a mostrarse pendiente.`;
    if (!window.confirm(question)) return;
    try {
      await updateOperationRecord('assignments', row.id, { completedDate: finishing ? today : '' });
      collection.reload();
      onNotice?.(finishing ? 'Asignación finalizada.' : 'Asignación reabierta.');
    } catch (err) {
      onNotice?.(err?.message || 'No se pudo actualizar la asignación.', 'error');
    }
  };
  return <>
    <RecordPanel title="Asignaciones" description="Dedicación de cada talento por tower, LoB y cliente, con fechas opcionales de inicio y fin. Pulsa una fila para editarla. Se avisa cuando la dedicación simultánea supera el 100 %." tableId="people-assignments"
      columns={[
        { id: 'talentName', label: 'Talento', value: (row) => row.talentName },
        { id: 'towerName', label: 'Tower', value: (row) => row.towerName },
        { id: 'lobName', label: 'LoB', value: (row) => row.lobName },
        { id: 'clientName', label: 'Cliente', value: (row) => row.clientName },
        { id: 'percentage', label: '% asignación', type: 'number', value: (row) => row.percentage, render: (row) => formatNumber(row.percentage, { suffix: ' %' }) },
        { id: 'startDate', label: 'Fecha inicio', type: 'date', value: (row) => row.startDate },
        { id: 'endDate', label: 'Fecha fin', type: 'date', value: (row) => row.endDate },
        { id: 'completion', label: 'Finalización', sortable: false, value: (row) => row.completedDate, cellClassName: 'ops-wrap',
          render: (row) => (row.endDate && row.endDate <= today
            ? <button type="button" className={row.completedDate ? 'button button-secondary' : 'button button-primary'} onClick={() => void toggleCompletion(row)}>{row.completedDate ? 'Reabrir asignacion' : 'Finalizar asignacion'}</button>
            : (row.completedDate || '—')) },
        { id: 'total', label: 'Pico simultáneo del talento', type: 'number', value: (row) => totals.get(row.talentId), render: (row) => { const total = totals.get(row.talentId) || 0; return <span className={total > 100 ? 'status-pill orange' : 'status-pill green'}>{formatNumber(total, { suffix: ' %' })}{total > 100 ? ' · supera el 100 %' : ''}</span>; } },
      ]}
      rows={rows} totalCount={collection.records.length} query={query} onQueryChange={setQuery} searchLabel="Buscar asignaciones"
      createLabel="Nueva asignación" onCreate={() => actions.setEditing({})} onEdit={actions.setEditing} onDelete={actions.remove}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar asignación de ${row.talentName}`}
      emptyMessage="Todavía no hay asignaciones." loading={collection.loading} error={collection.error} onRetry={collection.reload}>
      {overAllocated.length > 0 && <p className="ops-warning" role="status">Aviso: {overAllocated.map((item) => `${item.talentName} (${formatNumber(item.total, { suffix: ' %' })})`).join(', ')} {overAllocated.length === 1 ? 'supera' : 'superan'} el 100 % de dedicación simultánea.</p>}
    </RecordPanel>
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar asignación' : 'Nueva asignación'}
      fields={[
        { id: 'talentId', label: 'Talento', type: 'select', required: true, wide: true, placeholder: 'Selecciona un talento', options: talentOptions(talents) },
        { id: 'towerId', label: 'Tower', type: 'select', placeholder: 'Sin tower', options: masterOptions(towers, editing.towerId) },
        { id: 'lobId', label: 'LoB', type: 'select', placeholder: 'Sin LoB', options: masterOptions(lobs, editing.lobId) },
        { id: 'clientId', label: 'Cliente', type: 'select', placeholder: 'Sin cliente', options: masterOptions(clients, editing.clientId) },
        { id: 'percentage', label: '% asignación', type: 'number', required: true, hint: 'Entre 0 y 100; se admiten decimales (p. ej. 62,5).' },
        { id: 'startDate', label: 'Fecha inicio', type: 'date', hint: 'Opcional. Vacía = desde siempre.' },
        { id: 'endDate', label: 'Fecha fin', type: 'date', hint: 'Opcional. Aparece en el Calendario.' },
        { id: 'completedDate', label: 'Fecha de finalización', type: 'date', hint: 'Opcional. Se marca también desde el botón «Finalizar asignacion» de la tabla.' },
      ]}
      initialValues={{ talentId: editing.talentId || '', towerId: editing.towerId || '', lobId: editing.lobId || '', clientId: editing.clientId || '', percentage: numberToInput(editing.percentage), startDate: editing.startDate || '', endDate: editing.endDate || '', completedDate: editing.completedDate || '' }}
      validate={(values) => validateAssignmentForm({ ...values, assignments: collection.records, excludeId: editing.id })} formFields={ASSIGNMENT_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
  </>;
}

const COURSE_TEXT_FIELDS = [['family', 'Familia'], ['istqbCategory', 'Categoría ISTQB'], ['types', 'Tipos'], ['provider', 'Proveedor'], ['level', 'Nivel']];

/** Link opened in a new tab, only for http(s) URLs. */
function ExternalLink({ url, label = 'Abrir', className }) {
  const href = safeExternalUrl(url);
  return href ? <a className={className} href={href} target="_blank" rel="noopener noreferrer">{label}<span className="sr-only"> (se abre en una pestaña nueva)</span></a> : '—';
}

/** SAP team-calendar shortcut through an explicitly installed userscript. */
function VacationsPanel() {
  return <section className="secondary-panel vacations-panel" aria-labelledby="vacations-title">
    <div className="secondary-panel-heading"><div><h2 id="vacations-title">Vacaciones</h2><p>Consulta de ausencias en SuccessFactors. Los datos de vacaciones se gestionan en SAP; desde aquí se abren sus accesos directos.</p></div></div>
    <div className="vacations-body">
      <article className="vacations-card" aria-labelledby="vacations-list-title">
        <h3 id="vacations-list-title">Lista de vacaciones</h3>
        <p>Abre la consulta de ausencias de SuccessFactors (/sf/timeoff) con tu sesión corporativa.</p>
        <div className="vacations-card-actions"><ExternalLink className="button button-primary" url={VACATIONS_URL} label="Lista de vacaciones" /></div>
      </article>
      <article className="vacations-card" aria-labelledby="vacations-team-title">
        <h3 id="vacations-team-title">Calendario de equipo (reportes directos)</h3>
        <ol className="vacations-steps">
          <li>Para aplicar el filtro con un clic, instala y autoriza una sola vez el userscript en tu navegador. El CRM no puede inyectar código en SAP por ser otro origen.</li>
          <li>Después de instalarlo, abre el acceso directo del calendario de equipo.</li>
        </ol>
        <div className="vacations-card-actions">
          <a className="button button-secondary" href={TEAM_ABSENCE_USERSCRIPT_PATH} target="_blank" rel="noopener noreferrer">Instalar userscript de SAP<span className="sr-only"> (se abre en una pestaña nueva)</span></a>
          <ExternalLink className="button button-primary" url={TEAM_ABSENCE_URL} label="Abrir calendario de equipo con reportes directos" />
        </div>
        <p className="vacations-note">El userscript solo actúa en el tenant de SuccessFactors indicado y cuando la URL incluye el marcador dedicado; no lee credenciales ni realiza solicitudes externas.</p>
        <p className="vacations-note">Acceso directo sin automatización: <ExternalLink url={VACATIONS_URL} label="abrir /sf/timeoff" />.</p>
      </article>
    </div>
  </section>;
}

const priceText = (value) => (value === null || value === undefined || value === '' ? '' : formatCurrency(value));

function TrainingCatalogPanel({ collection, reloadPlan, onNotice, filter = null }) {
  const [query, setQuery] = useState(filter?.query || '');
  const [categoryFilter, setCategoryFilter] = useState(filter?.category || '');
  const [typeFilter, setTypeFilter] = useState(filter?.type || '');
  const [detail, setDetail] = useState(null);
  const reload = () => { collection.reload(); reloadPlan(); };
  const actions = useRecordActions('training-catalog', { reload, onNotice, describe: (row) => row.name, noun: 'la formación' });
  useEffect(() => {
    if (!filter) return;
    setQuery(filter.query || '');
    setCategoryFilter(filter.category || '');
    setTypeFilter(filter.type || '');
  }, [filter]);
  const rows = filterRecords(collection.records, query, ['name', 'family', 'istqbCategory', 'types', 'provider', 'level', 'description'])
    .filter((row) => !categoryFilter || row.istqbCategory === categoryFilter)
    .filter((row) => !typeFilter || row.types === typeFilter);
  const editing = actions.editing;
  const suggestions = (key) => mergeOptions([], collection.records.map((row) => row[key]));
  const categoryOptions = mergeOptions([], collection.records.map((row) => row.istqbCategory));
  const typeOptions = mergeOptions([], collection.records.map((row) => row.types));
  return <>
      <RecordPanel title="Catálogo de formación" description="Formaciones y certificaciones disponibles. Pulsa una fila para editar su ficha. No se puede eliminar una formación usada en el plan de formación o en «Certificaciones por talento»." tableId="people-training-catalog"
      columns={[
        { id: 'name', label: 'Formación', value: (row) => row.name, cellClassName: 'ops-wrap' },
        ...COURSE_TEXT_FIELDS.map(([key, label]) => ({ id: key, label, value: (row) => row[key] })),
        { id: 'description', label: 'Descripción', value: (row) => row.description, render: (row) => row.description ? <span className="ops-clamp" title={row.description}>{row.description}</span> : '—', cellClassName: 'ops-wrap' },
        { id: 'approxPrice', label: 'Precio aprox', type: 'number', value: (row) => row.approxPrice, render: (row) => priceText(row.approxPrice) || '—' },
        { id: 'estimatedHours', label: 'Horas Estimadas', type: 'number', value: (row) => row.estimatedHours, render: (row) => formatNumber(row.estimatedHours) || '—' },
        { id: 'url', label: 'Enlace', value: (row) => row.url, render: (row) => <ExternalLink url={row.url} /> },
        // "No expira" sorts after every finite validity.
        { id: 'validityMonths', label: 'Vigencia/Meses', type: 'number', value: (row) => (row.noExpiry ? 100000 : row.validityMonths), render: (row) => (row.noExpiry ? 'No expira' : formatNumber(row.validityMonths) || '—') },
      ]}
      rows={rows} totalCount={collection.records.length} query={query} onQueryChange={setQuery} searchLabel="Buscar formaciones"
      createLabel="Crear certificación" onCreate={() => actions.setEditing({})} onEdit={actions.setEditing} onDelete={actions.remove} onDetails={setDetail}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar ${row.name}`}
      emptyMessage="Todavía no hay formaciones en el catálogo." loading={collection.loading} error={collection.error} onRetry={collection.reload}>
      <div className="ops-filters" role="group" aria-label="Filtros del catálogo de formación">
        <label className="filter-select ops-filter-select"><span>Categoría ISTQB</span><select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="">Todas</option>{categoryOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
        <label className="filter-select ops-filter-select"><span>Tipos</span><select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}><option value="">Todos</option>{typeOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      </div>
    </RecordPanel>
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar formación' : 'Crear certificación'}
      fields={[
        { id: 'name', label: 'Formación', required: true, wide: true },
        ...COURSE_TEXT_FIELDS.map(([key, label]) => ({ id: key, label, type: 'combo', options: suggestions(key) })),
        { id: 'estimatedHours', label: 'Horas Estimadas', type: 'number' },
        { id: 'approxPrice', label: 'Precio aprox (€)', type: 'number', hint: 'Opcional. Precio orientativo en euros.' },
        { id: 'validityMonths', label: 'Vigencia (meses)', type: 'number', disabled: (values) => values.noExpiry,
          hint: 'Opcional. Meses de validez del certificado.' },
        { id: 'noExpiry', label: 'No expira', type: 'checkbox', hint: 'La certificación no caduca: la vigencia se deja vacía.',
          onChange: (checked) => (checked ? { validityMonths: '' } : {}) },
        { id: 'url', label: 'Enlace', type: 'url', wide: true },
        { id: 'description', label: 'Descripción', type: 'textarea', wide: true },
      ]}
      initialValues={{
        name: editing.name || '', ...Object.fromEntries(COURSE_TEXT_FIELDS.map(([key]) => [key, editing[key] || ''])),
        estimatedHours: numberToInput(editing.estimatedHours), validityMonths: editing.noExpiry ? '' : numberToInput(editing.validityMonths), url: editing.url || '',
        noExpiry: Boolean(editing.noExpiry), approxPrice: numberToInput(editing.approxPrice), description: editing.description || '',
      }}
      validate={validateCourseForm} formFields={COURSE_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
    {detail && <DetailsDialog eyebrow={EYEBROW} title={detail.name} onClose={() => setDetail(null)} rows={[
      { label: 'Formación', value: detail.name },
      ...COURSE_TEXT_FIELDS.map(([key, label]) => ({ label, value: detail[key] })),
      { label: 'Descripción', value: detail.description },
      { label: 'Precio aprox', value: priceText(detail.approxPrice) },
      { label: 'Horas estimadas', value: formatNumber(detail.estimatedHours) },
      { label: 'Vigencia', value: validityLabel(detail) },
      { label: 'Enlace', value: detail.url ? <ExternalLink url={detail.url} label={detail.url} /> : '' },
      { label: 'Creado', value: formatDateTime(detail.createdAt) },
      { label: 'Actualizado', value: formatDateTime(detail.updatedAt) },
    ]} />}
  </>;
}

function TrainingPlanPanel({ collection, courses, talents, onNotice, filter = null }) {
  const currentYear = new Date().getFullYear();
  const [query, setQuery] = useState('');
  const [yearFilter, setYearFilter] = useState(filter?.year || String(currentYear));
  const [statusFilter, setStatusFilter] = useState(filter?.status || '');
  const [recordIds, setRecordIds] = useState(Array.isArray(filter?.recordIds) ? filter.recordIds : null);
  const actions = useRecordActions('training-plan', { reload: collection.reload, onNotice, describe: (row) => `${row.talentName} · ${row.courseLabel}`, noun: 'la fila del plan' });
  useEffect(() => {
    if (!filter) return;
    setYearFilter(filter.year || String(currentYear));
    setStatusFilter(filter.status || '');
    setRecordIds(Array.isArray(filter.recordIds) ? filter.recordIds : null);
  }, [filter, currentYear]);
  const statusOptions = mergeOptions(PLAN_STATUS_DEFAULTS, collection.records.map((row) => row.status));
  const visibleStatusOptions = statusFilter === 'none' ? mergeOptions(statusOptions, ['Sin informar']) : statusOptions;
  const baseYearOptions = planYearOptions(collection.records, currentYear);
  const yearOptions = yearFilter && !baseYearOptions.some((option) => option.value === yearFilter)
    ? [{ value: yearFilter, label: yearFilter }, ...baseYearOptions]
    : baseYearOptions;
  const yearRows = filterPlanByYear(collection.records, yearFilter);
  const rows = filterRecords(yearRows, query, ['talentName', 'task', 'courseLabel', 'family', 'status', 'evidence', 'nextStep'])
    .filter((row) => !statusFilter || (statusFilter === 'none' ? !row.status : row.status === statusFilter))
    .filter((row) => !recordIds || recordIds.includes(row.id));
  const editing = actions.editing;
  const courseById = new Map(courses.map((course) => [course.id, course]));
  const dateColumn = (id, label) => ({ id, label, type: 'date', value: (row) => row[id] });
  return <>
    <RecordPanel title="Plan de formación" description="Formación planificada por persona. Pulsa una fila para editarla. El curso puede venir del catálogo o escribirse libremente." tableId="people-training-plan"
      columns={[
        { id: 'talentName', label: 'QA', value: (row) => row.talentName },
        { id: 'task', label: 'Tarea', value: (row) => row.task },
        { id: 'courseLabel', label: 'Curso/Certificado', value: (row) => row.courseLabel, render: (row) => <>{row.courseLabel}{!row.courseId && <span className="status-pill gray ops-inline-pill">Fuera de catálogo</span>}</>, cellClassName: 'ops-wrap' },
        { id: 'family', label: 'Familia', value: (row) => row.family },
        { id: 'estimatedHours', label: 'Horas Estimadas', type: 'number', value: (row) => row.estimatedHours, render: (row) => formatNumber(row.estimatedHours) || '—' },
        { id: 'dedicatedHours', label: 'Horas dedicadas totales', type: 'number', value: (row) => row.dedicatedHours, render: (row) => formatNumber(row.dedicatedHours) || '—' },
        { id: 'progress', label: 'Avance', type: 'number', value: (row) => row.progress, render: (row) => <span className={`plan-progress plan-progress-${planProgressTone(row.progress)}`}>{formatNumber(row.progress, { suffix: ' %' }) || '—'}</span> },
        { id: 'status', label: 'Estado', value: (row) => row.status },
        dateColumn('startDate', 'Fecha Inicio'),
        dateColumn('plannedEndDate', 'Fecha Fin Prevista'),
        dateColumn('actualEndDate', 'Fecha Fin Real'),
        { id: 'evidence', label: 'Evidencia', value: (row) => row.evidence, cellClassName: 'ops-wrap' },
        { id: 'nextStep', label: 'Próximo Paso', value: (row) => row.nextStep, cellClassName: 'ops-wrap' },
        { ...dateColumn('expiryDate', 'Fecha de caducidad'), render: (row) => <DateWithExpiry date={row.expiryDate} /> },
      ]}
      rows={rows} totalCount={yearRows.length} query={query} onQueryChange={setQuery} searchLabel="Buscar en el plan de formación"
      createLabel="Nueva fila del plan" onCreate={() => actions.setEditing({})} onEdit={actions.setEditing} onDelete={actions.remove}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar fila del plan de ${row.talentName}`}
      emptyMessage={collection.records.length === 0 ? 'Todavía no hay formación planificada.' : 'No hay filas del plan en el año seleccionado.'} loading={collection.loading} error={collection.error} onRetry={collection.reload}>
      <div className="ops-filters" role="group" aria-label="Filtros del plan de formación">
        <label className="filter-select ops-filter-select"><span>Año (fecha inicio)</span><select value={yearFilter} onChange={(event) => setYearFilter(event.target.value)}>
          {yearOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>
        <label className="filter-select ops-filter-select"><span>Estado</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="">Todos</option>{visibleStatusOptions.map((status) => <option key={status} value={status === 'Sin informar' ? 'none' : status}>{status}</option>)}</select></label>
        {yearFilter !== ALL_YEARS && <span className="field-hint">Filas cuya «Fecha Inicio» es de ese año; «Sin fecha» agrupa las filas sin fecha de inicio.</span>}
      </div>
      {recordIds && <ReportRecordFilter count={recordIds.length} singular="fila del plan" plural="filas del plan" onClear={() => setRecordIds(null)} />}
    </RecordPanel>
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar fila del plan' : 'Nueva fila del plan'}
      fields={[
        { id: 'talentId', label: 'QA (persona)', type: 'select', required: true, wide: true, placeholder: 'Selecciona una persona', options: talentOptions(talents) },
        // Formaciones first; picking a course always brings its family and hours (still editable).
        { id: 'courseId', label: 'Curso/Certificado del catálogo', type: 'select', wide: true, placeholder: 'Otro (fuera del catálogo)', options: courseSelectOptions(courses),
          onChange: (value) => coursePlanDefaults(value ? courseById.get(value) : null) },
        { id: 'courseName', label: 'Curso/Certificado (texto libre)', wide: true, required: true, visible: (values) => !values.courseId, hint: 'Si el curso no está en el catálogo, escribe su nombre.' },
        { id: 'task', label: 'Tarea' },
        { id: 'family', label: 'Familia', type: 'combo', options: mergeOptions([], [...courses.map((course) => course.family), ...collection.records.map((row) => row.family)]) },
        { id: 'estimatedHours', label: 'Horas Estimadas', type: 'number' },
        { id: 'dedicatedHours', label: 'Horas dedicadas totales', type: 'number' },
        { id: 'progress', label: 'Avance (%)', type: 'number', hint: 'Puede superar el 100 % si se dedicaron más horas de las estimadas.' },
        { id: 'status', label: 'Estado', type: 'select', options: statusOptions },
        { id: 'startDate', label: 'Fecha Inicio', type: 'date' },
        { id: 'plannedEndDate', label: 'Fecha Fin Prevista', type: 'date' },
        { id: 'actualEndDate', label: 'Fecha Fin Real', type: 'date' },
        { id: 'expiryDate', label: 'Fecha de caducidad', type: 'date' },
        { id: 'evidence', label: 'Evidencia', type: 'textarea', wide: true },
        { id: 'nextStep', label: 'Próximo Paso', type: 'textarea', wide: true },
      ]}
      initialValues={{
        talentId: editing.talentId || '', courseId: editing.courseId || '', courseName: editing.courseId ? '' : (editing.courseName || ''), task: editing.task || '',
        family: editing.family || '', estimatedHours: numberToInput(editing.estimatedHours), dedicatedHours: numberToInput(editing.dedicatedHours), progress: numberToInput(editing.progress),
        status: editing.status || '', startDate: editing.startDate || '', plannedEndDate: editing.plannedEndDate || '', actualEndDate: editing.actualEndDate || '',
        expiryDate: editing.expiryDate || '', evidence: editing.evidence || '', nextStep: editing.nextStep || '',
      }}
      validate={validatePlanForm} formFields={PLAN_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
  </>;
}

const ALL_YEARS_FILTER = 'all';
const STATUS_TONES = { Pendiente: 'gray', Cumplido: 'green', 'No cumplido': 'orange' };

const isTerminalPerformanceStatus = (status) => status === 'Cumplido' || status === 'No cumplido';

/** Counts per status, so a person/year row summarises its objectives without a single status. */
function performanceStatusSummary(group) {
  const parts = PERFORMANCE_STATUSES.map((status) => {
    const count = group.objectives.filter((objective) => objective.status === status).length;
    return count ? `${count} ${status}` : '';
  }).filter(Boolean);
  return parts.join(' · ') || '—';
}

/** Group detail: every objective of one person and year, including its notes and actions. */
function PerformanceGroupDialog({ group, reviewActions, collection, updatingId, setStatus, onClose }) {
  const access = useModuleAccess();
  return <DetailsDialog eyebrow={EYEBROW} title={`${group.talentName} · ${group.year}`} onClose={onClose} rows={[
    { label: 'Talento', value: group.talentName },
    { label: 'Año', value: group.year },
    { label: 'Objetivos', value: group.objectives.length },
    { label: 'Índice de cumplimiento', value: <span className={`status-pill ${group.tone}`}>{group.complianceIndex}%</span> },
    { label: 'Estado de los objetivos', value: performanceStatusSummary(group) },
  ]}>
    <ol className="performance-objectives">
      {group.objectives.map((objective) => <li key={objective.id} className="performance-objective">
        <div className="performance-objective-heading">
          <strong>{objective.objective}</strong>
          <span className="performance-objective-controls action-button-group">
            {access.canEdit && <button type="button" className="inline-link" onClick={() => reviewActions.setEditing(objective)}>Editar</button>}
            {access.canDelete && <button type="button" className="inline-link comment-delete" onClick={() => reviewActions.remove(objective)}>Eliminar</button>}
          </span>
        </div>
        <span className="ops-status-cell">
          <span className={`status-pill ${STATUS_TONES[objective.status] || 'gray'}`} aria-hidden="true">{objective.status}</span>
          <select className="ops-status-select" value={objective.status} disabled={!access.canEdit || updatingId === objective.id} onChange={(event) => setStatus(objective, event.target.value)} aria-label={`Estado de «${objective.objective}»`}>
            {PERFORMANCE_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
        </span>
        <dl className="detail-list">
          {isTerminalPerformanceStatus(objective.status) && <>
            <div><dt>Comentario del resultado</dt><dd>{objective.resultComment || '—'}</dd></div>
            <div><dt>Fecha del resultado</dt><dd>{objective.resultDate || '—'}</dd></div>
          </>}
          <div><dt>Enlace</dt><dd>{objective.linkUrl ? <ExternalLink url={objective.linkUrl} label={objective.linkTitle || 'Abrir'} /> : '—'}</dd></div>
          <div><dt>Notas</dt><dd>{objective.notes || '—'}</dd></div>
        </dl>
        <RecordActions type="performance-reviews" id={objective.id} onMutation={collection.reload} />
      </li>)}
    </ol>
  </DetailsDialog>;
}

/** Evaluación de desempeño: one row per person and year, with every objective in its detail dialog. */
function PerformanceReviewPanel({ collection, talents, onNotice }) {
  const currentYear = new Date().getFullYear();
  const [query, setQuery] = useState('');
  const [yearFilter, setYearFilter] = useState(String(currentYear));
  const [talentFilter, setTalentFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const [detailKey, setDetailKey] = useState('');
  const [updatingId, setUpdatingId] = useState('');
  const actions = useRecordActions('performance-reviews', { reload: collection.reload, onNotice, describe: (row) => row.objective, noun: 'el objetivo' });
  const allYears = yearFilter === ALL_YEARS_FILTER;
  const yearRecords = allYears ? collection.records : collection.records.filter((row) => String(row.year) === yearFilter);
  const allGroups = groupPerformanceReviews(yearRecords, { allYears });
  const rows = filterRecords(allGroups, query, ['talentName', 'year', (row) => row.objectives.map((objective) => objective.objective).join(' ')])
    .filter((row) => !talentFilter || row.talentId === talentFilter);
  const detail = rows.find((group) => group.key === detailKey) || null;
  const setStatus = async (row, status) => {
    if (status === row.status) return;
    setUpdatingId(row.id);
    try {
      await updateOperationRecord('performance-reviews', row.id, { status });
      onNotice(`Objetivo marcado como «${status}».`);
      collection.reload();
    } catch (err) {
      onNotice(err?.message || 'No se pudo cambiar el estado.', 'error');
    } finally {
      setUpdatingId('');
    }
  };
  const createMany = async (payload) => {
    try {
      const result = await createOperationRecord('performance-reviews', payload);
      const count = result?.records?.length || 0;
      onNotice?.(count === 1 ? 'Se creó 1 objetivo.' : `Se crearon ${count} objetivos.`);
      collection.reload();
    } catch (err) {
      onNotice?.(err?.message || 'No se pudieron crear los objetivos.', 'error');
      throw err;
    }
  };
  return <>
    <RecordPanel title="Evaluación de desempeño" description="Objetivos anuales de cada talento, agrupados por persona y año. Pulsa una fila para ver todos los objetivos y sus notas y acciones." tableId="people-performance-review"
      columns={[
        { id: 'talentName', label: 'Talento', value: (row) => row.talentName },
        { id: 'year', label: 'Año', value: (row) => row.year },
        { id: 'objectives', label: 'Objetivos', type: 'number', value: (row) => row.objectives.length },
        { id: 'statusSummary', label: 'Estado de los objetivos', value: performanceStatusSummary, cellClassName: 'ops-wrap' },
        { id: 'complianceIndex', label: 'Índice de cumplimiento', type: 'number', value: (row) => row.complianceIndex,
          render: (row) => <span className={`status-pill ${row.tone}`}>{row.complianceIndex}%</span> },
      ]}
      rows={rows} totalCount={allGroups.length} query={query} onQueryChange={setQuery} searchLabel="Buscar evaluaciones"
      createLabel="Nuevos objetivos" onCreate={() => setCreating(true)} onDetails={(group) => setDetailKey(group.key)}
      onRowClick={(group) => setDetailKey(group.key)} rowAriaLabel={(group) => `Ver evaluación de ${group.talentName} (${group.year})`}
      emptyMessage="Todavía no hay objetivos de evaluación de desempeño." loading={collection.loading} error={collection.error} onRetry={collection.reload}>
      <div className="ops-filters" role="group" aria-label="Filtros de evaluación de desempeño">
        <label className="filter-select ops-filter-select"><span>Año</span><select value={yearFilter} onChange={(event) => setYearFilter(event.target.value)}>
          {performanceYears(collection.records, currentYear).map((year) => <option key={year} value={String(year)}>{year}</option>)}
          <option value={ALL_YEARS_FILTER}>Todos los años</option>
        </select></label>
        <label className="filter-select ops-filter-select"><span>Talento</span><select value={talentFilter} onChange={(event) => setTalentFilter(event.target.value)}>
          <option value="">Todos</option>{talents.map((talent) => <option key={talent.id} value={talent.id}>{talent.name}</option>)}
        </select></label>
      </div>
    </RecordPanel>
    {creating && <PerformanceCreateDialog talents={talents} defaultTalentId={talentFilter} defaultYear={yearFilter === ALL_YEARS_FILTER ? currentYear : Number(yearFilter)} onSave={createMany} onClose={() => setCreating(false)} />}
    {detail && <PerformanceGroupDialog group={detail} reviewActions={actions} collection={collection} updatingId={updatingId} setStatus={setStatus} onClose={() => setDetailKey('')} />}
    {actions.editing && <RecordDialog eyebrow={EYEBROW} title="Editar objetivo"
      fields={[
        { id: 'talentId', label: 'Talento', type: 'select', required: true, wide: true, placeholder: 'Selecciona un talento', options: talentOptions(talents) },
        { id: 'year', label: 'Año', type: 'number', required: true },
        { id: 'status', label: 'Estado', type: 'select', options: PERFORMANCE_STATUSES, placeholder: DEFAULT_PERFORMANCE_STATUS },
        { id: 'objective', label: 'Objetivo', type: 'textarea', required: true, wide: true },
        { id: 'resultComment', label: 'Comentario del resultado', type: 'textarea', wide: true,
          visible: (values) => isTerminalPerformanceStatus(values.status), hint: 'Opcional. Explica el resultado del objetivo.' },
        { id: 'resultDate', label: 'Fecha del resultado', type: 'readonly', compute: (values) => values.resultDate || '',
          visible: (values) => isTerminalPerformanceStatus(values.status), hint: 'Se registra automáticamente al marcar «Cumplido» o «No cumplido».' },
        { id: 'linkTitle', label: 'Título del enlace' },
        { id: 'linkUrl', label: 'Enlace', type: 'url' },
        { id: 'notes', label: 'Notas', type: 'textarea', wide: true },
      ]}
      initialValues={{ talentId: actions.editing.talentId || '', year: actions.editing.year ? String(actions.editing.year) : '', status: actions.editing.status || '', objective: actions.editing.objective || '', resultComment: actions.editing.resultComment || '', resultDate: actions.editing.resultDate || '', linkTitle: actions.editing.linkTitle || '', linkUrl: actions.editing.linkUrl || '', notes: actions.editing.notes || '' }}
      validate={validatePerformanceForm} formFields={PERFORMANCE_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {actions.deleteDialog}
  </>;
}

const emptyObjective = () => ({ key: Math.random().toString(36).slice(2), objective: '', linkTitle: '', linkUrl: '', notes: '' });

/** Create dialog: one talent and year, and as many objectives as needed (each becomes a row). */
function PerformanceCreateDialog({ talents, defaultTalentId = '', defaultYear, onSave, onClose }) {
  const [values, setValues] = useState({ talentId: defaultTalentId, year: String(defaultYear), objectives: [emptyObjective()] });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fieldErrors = useFieldErrors();
  const dialogRef = useRef(null);
  const lastObjectiveRef = useRef(null);
  const [focusLast, setFocusLast] = useState(false);
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  useEffect(() => { if (focusLast) { lastObjectiveRef.current?.focus(); setFocusLast(false); } }, [focusLast]);
  const setField = (field, value) => { fieldErrors.clear(field); setValues((current) => ({ ...current, [field]: value })); };
  const setObjective = (index, field, value) => {
    fieldErrors.clear(`objectives.${index}.${field}`);
    setValues((current) => ({ ...current, objectives: current.objectives.map((item, itemIndex) => (itemIndex === index ? { ...item, [field]: value } : item)) }));
  };
  const addObjective = () => { setValues((current) => ({ ...current, objectives: [...current.objectives, emptyObjective()] })); setFocusLast(true); };
  const removeObjective = (index) => { fieldErrors.show({}); setValues((current) => ({ ...current, objectives: current.objectives.filter((_, itemIndex) => itemIndex !== index) })); };
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (fieldErrors.show(validatePerformanceCreateForm(values))) return;
    setSaving(true);
    try {
      await onSave({
        talentId: values.talentId, year: values.year,
        objectives: values.objectives.map(({ objective, linkTitle, linkUrl, notes }) => ({ objective, linkTitle, linkUrl, notes, status: DEFAULT_PERFORMANCE_STATUS })),
      });
      onClose();
    } catch (err) {
      setError(err?.message || 'No se pudieron crear los objetivos.');
    } finally {
      setSaving(false);
    }
  };
  const objectiveField = (index, field, label, control) => <FormField form={fieldErrors} field={`objectives.${index}.${field}`} label={label} required={field === 'objective'} className={field === 'objective' || field === 'notes' ? 'wide' : ''}>{control}</FormField>;
  return <ResizableDialog kind="performance-create" ref={dialogRef} className="opportunity-dialog compact-dialog performance-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">{EYEBROW}</span><h2>Nuevos objetivos</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>
      <div className="form-grid">
        <FormField form={fieldErrors} field="talentId" label="Talento" required className="wide">
          <select value={values.talentId} onChange={(event) => setField('talentId', event.target.value)} required {...fieldErrors.fieldProps('talentId')}><option value="">Selecciona un talento</option>{talents.map((talent) => <option key={talent.id} value={talent.id}>{talent.name}</option>)}</select>
        </FormField>
        <FormField form={fieldErrors} field="year" label="Año" required>
          <input inputMode="numeric" value={values.year} onChange={(event) => setField('year', event.target.value)} required {...fieldErrors.fieldProps('year')} />
        </FormField>
      </div>
      <h3 className="form-section-title performance-objectives-title">Objetivos <span className="field-hint">Cada objetivo se crea como una fila en estado «{DEFAULT_PERFORMANCE_STATUS}».</span></h3>
      <ol className="performance-objectives">
        {values.objectives.map((item, index) => <li key={item.key} className="performance-objective">
          <div className="performance-objective-heading"><strong>Objetivo {index + 1}</strong>{values.objectives.length > 1 && <button type="button" className="inline-link" onClick={() => removeObjective(index)} aria-label={`Quitar el objetivo ${index + 1}`}>Quitar</button>}</div>
          <div className="form-grid">
            {objectiveField(index, 'objective', 'Objetivo', <textarea rows="2" ref={index === values.objectives.length - 1 ? lastObjectiveRef : undefined} value={item.objective} onChange={(event) => setObjective(index, 'objective', event.target.value)} required {...fieldErrors.fieldProps(`objectives.${index}.objective`)} />)}
            {objectiveField(index, 'linkTitle', 'Título del enlace', <input value={item.linkTitle} onChange={(event) => setObjective(index, 'linkTitle', event.target.value)} />)}
            {objectiveField(index, 'linkUrl', 'Enlace', <input type="url" inputMode="url" placeholder="https://" value={item.linkUrl} onChange={(event) => setObjective(index, 'linkUrl', event.target.value)} {...fieldErrors.fieldProps(`objectives.${index}.linkUrl`)} />)}
            {objectiveField(index, 'notes', 'Notas', <textarea rows="2" value={item.notes} onChange={(event) => setObjective(index, 'notes', event.target.value)} />)}
          </div>
        </li>)}
      </ol>
      <FieldError form={fieldErrors} field="objectives" />
      <button type="button" className="button button-secondary" onClick={addObjective}>+ Añadir otro objetivo</button>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancelar</button><button className="button button-primary" type="submit" disabled={saving}>{values.objectives.length === 1 ? 'Crear objetivo' : `Crear ${values.objectives.length} objetivos`}</button></div>
    </form>
  </ResizableDialog>;
}
