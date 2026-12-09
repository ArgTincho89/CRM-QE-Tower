import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNotice } from './NoticeContext.jsx';
import { initiativeCategories, initiativePriorities, initiativeStages, initiativeStatuses, opportunityContractTypes, opportunityMarketScopes, opportunityOrigins, opportunityOutcomes, opportunityServiceTypes, opportunityTypes, proposals, stages } from './data.js';
import { REUSABLE_REASON_LIMIT, contractTypeLabel, formatAiScore, isIsoDate, marketScopeLabel, parseAiScore, serviceTypeLabel } from './opportunityFields.js';
import { NO_CLIENT_LABEL, applyOriginChange, describeOpportunityOutcome, describeOpportunityType, isActiveOpportunity, opportunityClientLabel, opportunityNumberLabel, originInitiativeOptions, requiresOriginInitiative } from './opportunities.js';
import { DEFAULT_MASTER_DATA_TAB, DEFAULT_PEOPLE_TAB, DEFAULT_PROJECT_TAB, DEFAULT_REPORT_TAB, DEFAULT_TRAINING_TAB, MASTER_DATA_TABS, NAV_GROUPS, RESOURCE_PAGES, RESOURCE_SECTIONS, resolveNavigationTarget } from './navigation.js';
import { canNavigateBack, createNavigationEntry, navigationHash, navigationState, parseNavigationHash, parseNavigationState, readNavigationEntry } from './navigationHistory.js';
import { COLLAPSED_CARD_LIMIT, getColumnVisibility, moveOpportunityToStage, toggleColumnExpanded } from './kanban.js';
import { AMOUNT_CURRENCY, formatAmountInput, formatCurrency, parseAmount } from './money.js';
import { INITIATIVE_STATUS_FILTERS, addInitiative, buildOpportunityPrefill, describeInitiativeUrgency, filterInitiativeRecords, initiativeCategoryLabel, initiativeCountLabel, isActiveInitiative, mapInitiativeStage, removeInitiative, toInitiativeRecord } from './initiatives.js';
import { countActiveDeliveryProjects, DELIVERY_TYPES } from './people.js';
import { normalizeWorkspaceLinks, toWorkspaceLinkForm } from './workspaceLinks.js';
import { WorkspaceLinkList, WorkspaceLinksEditor } from './WorkspaceLinks.jsx';
import { agreementDisplayStatus, agreementExpiryDate, filterAgreements } from './agreements.js';
import { computeWeightedAmount } from './pipelineSummary.js';
import { navigateFromKpi, navigateFromOpportunityBreakdown } from './kpiNavigation.js';
import { assignmentCalendarNavigation } from './peopleNavigation.js';
import { ALL_YEARS, availableYears, computePipelineKpis, countReferencedClients } from './pipelineMetrics.js';
import { loadMasterDataTab, loadPipelineYear, loadViewMode, saveMasterDataTab, savePeopleTab, savePipelineYear, saveProjectTab, saveTrainingTab, saveViewMode } from './preferences.js';
import { buildServiceOptions, defaultServiceYear, previousServiceYear, serviceLabel, servicesOfYear, suggestNewServiceYear, yearNumbers } from './serviceYears.js';
import { ASSIGNED_TO_ME_FILTER, MISSING_OPPORTUNITY_TYPE_FILTER, MISSING_OPTION_FILTER, NOT_REUSABLE_FILTER, OPEN_OUTCOME_FILTER, REUSABLE_FILTER, UNASSIGNED_FILTER, createDefaultAdvancedFilters, filterPipelineCards, filterPipelineToolbar, matchesDeliveryType } from './pipelineFilters.js';
import { formatNotificationTime, markNotificationsRead, notificationTargetPage, unreadBadgeLabel } from './notifications.js';
import { getVersion, getMe, recordSessionActivity, login, logout, listOpportunities, listArchivedOpportunities, createOpportunity, updateOpportunity, archiveOpportunity, deleteOpportunity, restoreOpportunity, listClients, createClient, updateClient, deactivateClient, deleteClient, listTowers, createTower, updateTower, deleteTower, listServices, createService, updateService, deactivateService, deleteService, listServiceYears, createServiceYear, deleteServiceYear, listLobs, createLob, updateLob, deactivateLob, deleteLob, listPeople, createPerson, updatePerson, deactivatePerson, deletePerson, listInitiatives, listArchivedInitiatives, createInitiative, updateInitiative, archiveInitiative, restoreInitiative, deleteInitiative, unlinkInitiativeOpportunity, convertInitiative, listAgreements, createAgreement, updateAgreement, deleteAgreement, listInitiativeEvents, listAgreementEvents, listOperationRecords, listScheduledActions, listAllMilestones, listUsers, listNotifications, markNotificationRead, markAllNotificationsRead, listResources, uploadResourceDocument, replaceResourceDocument, updateResourceDocumentTitle, createResourceLink, updateResourceLink, deleteResourceDocument, deleteResourceLink, updateBuiltinResource, replaceBuiltinResourceDocument, deleteBuiltinResource, updateMilestone } from './api.js';
import AuthScreen from './AuthScreen.jsx';
import { ForcedPasswordChange, PasswordChangeDialog } from './PasswordChange.jsx';
import { ModuleScope, PermissionsProvider, useModuleAccess, usePermissions } from './PermissionsContext.jsx';
import UsersAdminPage from './UsersAdminPage.jsx';
import { ADMIN_PROFILE_ID, canViewPage, filterNavGroups, hasPermission, pageModules } from './permissions.js';
import CalendarPage from './Calendar.jsx';
import { toLocalIsoDate } from './calendar.js';
import { actionCountLabel, buildUpcomingActions, formatActionDate, UPCOMING_ACTIONS_HORIZON_DAYS } from './upcomingActions.js';
import { deriveHomeAlerts } from './homeAlerts.js';
import { clientLinkCounts, formatClientLinks } from './clientLinks.js';
import { watchSessionActivity } from './sessionTimeout.js';
import { deriveNextMilestone } from './recordActions.js';
import CardHistory from './CardHistory.jsx';
import ReportsPage, { ReportErrorBoundary } from './Reports.jsx';
import PeoplePage from './PeoplePage.jsx';
import ProjectsPage from './ProjectsPage.jsx';
import RecordComments from './RecordComments.jsx';
import RecordActions from './RecordActions.jsx';
import { fieldLabel } from './history.js';
import DataTable from './DataTable.jsx';
import MultiSelect from './MultiSelect.jsx';
import { FieldError, FormField, useFieldErrors } from './FormField.jsx';
import ResizableDialog from './ResizableDialog.jsx';
import { DateWithExpiry, DetailsDialog, NextActionDate, PageHeader, SearchBox, formatDateTime } from './OperationsUi.jsx';
import { AGREEMENT_FORM_FIELDS, INITIATIVE_FORM_FIELDS, MASTER_FORM_FIELDS, OPPORTUNITY_FORM_FIELDS, SERVICE_YEAR_FORM_FIELDS, mapServerFieldError, validateAgreementForm, validateInitiativeForm, validateMasterForm, validateOpportunityForm, validateServiceYearForm } from './formValidation.js';


const pageTitles = {
  home: ['Inicio'],
  pipeline: ['Oportunidades', 'Gestiona la cartera de oportunidades de calidad e ingeniería.'],
  initiatives: ['Iniciativas', 'Desarrollo de negocio previo o independiente de una oportunidad formal.'],
  clients: ['Clientes', 'Cuentas activas, responsables y oportunidades de desarrollo.'],
  proposals: ['Propuestas / Estimaciones', 'Preventa interna y propuestas externas vinculadas a oportunidades.'],
  agreements: ['Acuerdos Marco', 'Vigencia, responsables y renovaciones de acuerdos comerciales.'],
  crossSelling: ['Cross-selling', 'Las iniciativas de Cross-selling se mantienen independientes de las oportunidades.'],
  towers: ['Towers', 'Gestiona las towers y sus responsables.'],
  services: ['Servicios', 'Catálogo de servicios QE asignables a iniciativas y oportunidades.'],
  lobs: ['LoB', 'Líneas de negocio a las que se asocian las towers y las oportunidades.'],
  people: ['Responsables', 'Personas asignables a clientes, iniciativas y oportunidades.'],
  calendar: ['Calendario', 'Próximas acciones de iniciativas, oportunidades y proyectos, hitos de proyectos y fin de vigencia de los acuerdos marco.'],
  talents: ['Personas', 'Talentos del equipo QE: competencias, catálogo de actividades, asignaciones y formación.'],
  projects: ['Proyectos', 'Cartera de aplicaciones NAQ con servicio QA.'],
  analytics: ['Informes', 'Indicadores de actividad comercial y evolución del pipeline.'],
  users: ['Usuarios y perfiles', 'Cuentas de acceso y perfiles con sus permisos por módulo.'],
  settings: ['Configuración', 'Preferencias de tu cuenta.'],
  masterData: ['Datos Maestros', 'Clientes, LoB, towers, responsables y servicios compartidos por todo el equipo.'],
  resources: ['Recursos', 'Enlaces y documentos de referencia del equipo QE.'],
  'resource-quality-gates': ['Modelo de gobernanza de Quality Gates', 'Documento de referencia de la Oficina de Calidad.'],
  'resource-normativa-calidad': ['Normativa de calidad', 'Estrategia de calidad del portfolio: modelo extendido.'],
  'resource-agentic-quality-engineering': ['Agentic Quality Engineering', 'Wiki unificado del framework de Agentic Quality Engineering.'],
};

const APP_NAME = 'QE Operations Centre';

function normalizedRecordValue(value) {
  if (Array.isArray(value)) return value.map(normalizedRecordValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalizedRecordValue(value[key])]));
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const clean = value.trim();
    if (!clean) return '';
    if (/^-?\d+(\.\d+)?$/.test(clean)) return Number(clean);
    return clean;
  }
  return value;
}

function hasRecordChanges(current, next) {
  return Object.entries(next || {}).some(([key, value]) => {
    let existing = current?.[key];
    if (existing === undefined && key.endsWith('Ids')) {
      const relation = current?.[key.slice(0, -3) + 's'] || current?.[key.slice(0, -2)];
      if (Array.isArray(relation)) existing = relation.map((item) => typeof item === 'object' ? item.id : item);
    }
    const normalize = (item) => ['amount', 'addedValue', 'servicesAddedValue'].includes(key) && item !== '' && item !== null && item !== undefined
      ? parseAmount(item)
      : normalizedRecordValue(item);
    return JSON.stringify(normalize(value)) !== JSON.stringify(normalize(existing));
  });
}

// Screen shown on this load: restored from history.state (a reload), the URL hash (a shared link)
// or Home, the first entry of a fresh session.
const INITIAL_NAVIGATION = typeof window === 'undefined'
  ? createNavigationEntry({})
  : readNavigationEntry({ state: window.history.state, hash: window.location.hash });

function Icon({ name, size = 18 }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  const shapes = {
    home: <><path d="m3 10 9-7 9 7"/><path d="M5 9v11h14V9M9 20v-7h6v7"/></>,
    briefcase: <><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2"/></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>,
    target: <><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></>,
    file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h8"/></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/></>,
    share: <><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 10.7 6.8-4.4M8.6 13.3l6.8 4.4"/></>,
    grid: <><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/></>,
    chart: <><path d="M3 3v18h18"/><path d="m8 14 4-4 4 3 5-7"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.7 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.7-1l-1.7.7-1.4-2.4L7.3 15a8 8 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.7-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.7 1l1.7-.7 1.4 2.4-1.4 1.1a8 8 0 0 1-.1 2Z"/></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>,
    plus: <><path d="M12 5v14M5 12h14"/></>,
    chevron: <path d="m9 18 6-6-6-6"/>,
    filter: <><path d="M4 6h16M7 12h10M10 18h4"/></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    dots: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6"/></>,
    back: <><path d="M19 12H5M11 18l-6-6 6-6"/></>,
    list: <><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></>,
    table: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16M15 4v16"/></>,
    close: <><path d="m6 6 12 12M18 6 6 18"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    external: <><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></>,
    book: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/></>,
    shield: <><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/></>,
    lock: <><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></>,
  };
  return <svg {...common}>{shapes[name] || shapes.grid}</svg>;
}

function Avatar({ name, compact = false }) {
  const initials = (name || '?').split(' ').map((part) => part[0]).slice(0, 2).join('');
  return <span className={`avatar${compact ? ' avatar-small' : ''}`} aria-label={name}>{initials}</span>;
}

function App() {
  const [session, setSession] = useState({ status: 'loading', user: null });
  const [opportunities, setOpportunities] = useState([]);
  const [clients, setClients] = useState([]);
  const [towers, setTowers] = useState([]);
  const [services, setServices] = useState([]);
  const [lobs, setLobs] = useState([]);
  const [people, setPeople] = useState([]);
  const [initiatives, setInitiatives] = useState([]);
  const [appVersion, setAppVersion] = useState('');
  const [agreements, setAgreements] = useState([]);
  // Delivery projects feed the "Proyectos" KPI; failures keep the card at zero.
  const [deliveryProjects, setDeliveryProjects] = useState([]);
  // User accounts for "Asignado a" ({ id, name } only) and the current user's notifications.
  const [users, setUsers] = useState([]);
  const [notifications, setNotifications] = useState({ items: [], unreadCount: 0 });
  // "{entityType}:{id}" of the record opened from a mention notification: its dialog scrolls to "Comentarios".
  const [commentsFocus, setCommentsFocus] = useState('');
  const [oppState, setOppState] = useState('loading');
  const [page, setPage] = useState(INITIAL_NAVIGATION.page);
  const [resourcePreview, setResourcePreview] = useState(null);
  const [resourceCatalog, setResourceCatalog] = useState({ builtins: {} });
  const [usersAdminTab, setUsersAdminTab] = useState('users');
  // Entries pushed before this one; zero means Back would leave the app.
  const [navDepth, setNavDepth] = useState(INITIAL_NAVIGATION.depth);
  // Last "Datos Maestros" tab, persisted per browser.
  const [masterTab, setMasterTab] = useState(() => INITIAL_NAVIGATION.page === 'masterData' ? INITIAL_NAVIGATION.tab || loadMasterDataTab() : loadMasterDataTab());
  const [query, setQuery] = useState('');
  const [stageFilter, setStageFilter] = useState('all');
  const [towerFilter, setTowerFilter] = useState('all');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [advancedFilters, setAdvancedFilters] = useState(createDefaultAdvancedFilters);
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false);
  // The "Gestión" heading collapses the operational items of the sidebar.
  const [operationsCollapsed, setOperationsCollapsed] = useState(false);
  const [view, setViewState] = useState(() => INITIAL_NAVIGATION.view || loadViewMode('pipeline'));
  // CRM QE KPI year (a number or ALL_YEARS), persisted per browser; defaults to the current year.
  const [kpiYear, setKpiYearState] = useState(() => loadPipelineYear(new Date().getFullYear()));
  const [opportunityBreakdownOpen, setOpportunityBreakdownOpen] = useState(false);
  const [expandedColumns, setExpandedColumns] = useState({});
  const [editing, setEditing] = useState(null);
  const [archivedOpportunities, setArchivedOpportunities] = useState([]);
  const [archivedView, setArchivedView] = useState(false);
  const [archivedLoading, setArchivedLoading] = useState(false);
  const [archivedInitiatives, setArchivedInitiatives] = useState([]);
  const [initiativesArchivedView, setInitiativesArchivedView] = useState(false);
  const [initiativesArchivedLoading, setInitiativesArchivedLoading] = useState(false);
  const [editingInitiative, setEditingInitiative] = useState(null);
  const [editingAgreement, setEditingAgreement] = useState(null);
  const [masterEditing, setMasterEditing] = useState(null);
  // Fiscal years of the service catalog; `currentYear` comes from the server clock.
  const [serviceYears, setServiceYears] = useState({ years: [], currentYear: new Date().getFullYear() });
  const [selectedServiceYear, setSelectedServiceYear] = useState(null);
  const [creatingServiceYear, setCreatingServiceYear] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [mobileNav, setMobileNav] = useState(false);
  const [pendingCertificationTarget, setPendingCertificationTarget] = useState(null);
  // One strategy-card click opens the matching Formación tab with its filter ready to refine.
  const [trainingNavigation, setTrainingNavigation] = useState(null);
  // A report card opens Iniciativas with a status filter; any other navigation clears it.
  const [initiativeNavigation, setInitiativeNavigation] = useState(null);
  const [agreementNavigation, setAgreementNavigation] = useState(null);
  const [peopleNavigation, setPeopleNavigation] = useState(null);
  const [projectNavigation, setProjectNavigation] = useState(null);
  const [analyticsNavigation, setAnalyticsNavigation] = useState(null);
  // Milestones published by the open opportunity's "Notas y acciones". `null` until they load,
  // so legacy saved "Próximo hito" values stay visible in the meantime.
  const [recordMilestones, setRecordMilestones] = useState(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const showNotice = useNotice();
  // The board loads once the session is authenticated and no password change is pending.
  const boardReady = session.status === 'authenticated' && !session.user?.mustChangePassword;
  // Read at call time so the 20 s refresh always uses the latest permissions from /api/me.
  const permissionsRef = useRef(null);
  permissionsRef.current = session.user?.permissions || null;
  const canViewModule = (moduleId) => !permissionsRef.current || hasPermission(permissionsRef.current, moduleId, 'view');
  // Collections of a module the profile cannot view resolve empty instead of failing with 403.
  const whenAllowed = (moduleId, load, empty) => (canViewModule(moduleId) ? load() : Promise.resolve(empty));

  useEffect(() => {
    if (!boardReady || !RESOURCE_PAGES[page]) return undefined;
    let cancelled = false;
    listResources().then((catalog) => {
      if (!cancelled) setResourceCatalog({ builtins: catalog?.builtins || {} });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [boardReady, page]);

  // Single version source: package.json, served by GET /api/version.
  useEffect(() => {
    let cancelled = false;
    getVersion().then(({ version }) => { if (!cancelled) setAppVersion(String(version || '')); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Resolve the session on first load.
  useEffect(() => {
    let cancelled = false;
    getMe()
      .then(({ user }) => {
        if (!cancelled) setSession({ status: 'authenticated', user });
      })
      .catch(() => {
        if (!cancelled) setSession({ status: 'anonymous', user: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load the shared board whenever the session becomes authenticated.
  useEffect(() => {
    if (!boardReady) return;
    Promise.all([listClients(), listTowers(), listServices(), listLobs(), listPeople(), whenAllowed('initiatives', listInitiatives, { initiatives: [] }), whenAllowed('agreements', listAgreements, { agreements: [] }), listServiceYears(), listUsers()]).then(([c, t, s, l, p, i, a, y, u]) => {
      setUsers(u.users || []);
      setClients(c.records || []); setTowers(t.records || []); setServices(s.records || []); setLobs(l.records || []); setPeople(p.records || []);
      setInitiatives(i.initiatives || []); setAgreements(a.agreements || []);
      setServiceYears({ years: y.years || [], currentYear: y.currentYear ?? new Date().getFullYear() });
    }).catch((err) => {
      if (err?.status === 401) setSession({ status: 'anonymous', user: null });
      else showNotice(err?.message || 'No se pudieron cargar los datos maestros.', 'error');
    });
  }, [boardReady]);

  useEffect(() => {
    if (!boardReady) return undefined;
    let cancelled = false;
    whenAllowed('projects', () => listOperationRecords('delivery-projects'), { records: [] })
      .then((payload) => { if (!cancelled) setDeliveryProjects(Array.isArray(payload?.records) ? payload.records : []); })
      .catch((err) => {
        if (err?.status === 401) setSession({ status: 'anonymous', user: null });
      });
    return () => { cancelled = true; };
  }, [boardReady]);

  useEffect(() => {
    if (!boardReady) return;
    let cancelled = false;
    setOppState('loading');
    whenAllowed('opportunities', listOpportunities, { opportunities: [] })
      .then(({ opportunities: list }) => {
        if (cancelled) return;
        setOpportunities(Array.isArray(list) ? list : []);
        setOppState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        if (err?.status === 401) {
          setSession({ status: 'anonymous', user: null });
          return;
        }
        setOppState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [boardReady]);

  // Notifications ride on the shared-records refresh; a failure keeps the last known list.
  const refreshNotifications = () => {
    listNotifications()
      .then((result) => setNotifications({ items: result.notifications || [], unreadCount: Number(result.unreadCount) || 0 }))
      .catch((err) => {
        if (err?.status === 401) setSession({ status: 'anonymous', user: null });
      });
  };

  // Poll so two users see each other's changes without a manual refresh.
  useEffect(() => {
    if (!boardReady) return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      refreshNotifications();
      // Profile or permission changes made by an administrator reach the UI on the next refresh,
      // even when one of the collections below fails.
      const me = getMe().then((result) => {
        if (result?.user) setSession((current) => (current.status === 'authenticated' && JSON.stringify(current.user) !== JSON.stringify(result.user) ? { ...current, user: result.user } : current));
        return result;
      });
      Promise.all([me, whenAllowed('opportunities', listOpportunities, { opportunities: [] }), whenAllowed('initiatives', listInitiatives, { initiatives: [] }), listClients(), listTowers(), listServices(), listLobs(), listPeople(), whenAllowed('agreements', listAgreements, { agreements: [] }), listServiceYears(), listUsers(), whenAllowed('projects', () => listOperationRecords('delivery-projects'), { records: [] })])
        .then(([_me, { opportunities: list }, { initiatives: initiativeList }, clientResult, towerResult, serviceResult, lobResult, peopleResult, agreementResult, yearResult, userResult, deliveryProjectResult]) => {
          setUsers(userResult.users || []);
          setServiceYears({ years: yearResult.years || [], currentYear: yearResult.currentYear ?? new Date().getFullYear() });
          setOpportunities(Array.isArray(list) ? list : []);
          setInitiatives(Array.isArray(initiativeList) ? initiativeList : []);
          setClients(clientResult.records || []);
          setTowers(towerResult.records || []);
          setServices(serviceResult.records || []);
          setLobs(lobResult.records || []);
          setPeople(peopleResult.records || []);
          setAgreements(agreementResult.agreements || []);
          setDeliveryProjects(Array.isArray(deliveryProjectResult?.records) ? deliveryProjectResult.records : []);
        })
        .catch((err) => {
          if (err?.status === 401) setSession({ status: 'anonymous', user: null });
        });
    };
    refreshNotifications();
    const interval = window.setInterval(refresh, 20000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const onFocus = () => refresh();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [boardReady]);

  const pipelineCards = useMemo(
    () => opportunities.map((item) => ({ ...item, entityType: 'opportunity', cardKey: `opportunity:${item.id}` })),
    [opportunities],
  );
  const owners = useMemo(
    () => [...new Set(pipelineCards.map((item) => item.owner).filter(Boolean))].sort(),
    [pipelineCards],
  );
  const toolbarFilters = { query, stage: stageFilter, tower: towerFilter, owner: ownerFilter };
  // Search, toolbar selects and advanced filters apply to every CRM QE view, archived table included.
  const applyPipelineFilters = (records) => filterPipelineCards(filterPipelineToolbar(records, toolbarFilters), advancedFilters, { currentUserId: session.user?.id || '' });
  const advancedFilteredPipelineCards = useMemo(
    () => applyPipelineFilters(pipelineCards),
    [pipelineCards, query, stageFilter, towerFilter, ownerFilter, advancedFilters, session.user?.id],
  );
  const filteredPipelineOpportunities = advancedFilteredPipelineCards.filter((item) => item.entityType === 'opportunity');
  const filteredArchivedOpportunities = useMemo(
    () => applyPipelineFilters(archivedOpportunities),
    [archivedOpportunities, query, stageFilter, towerFilter, ownerFilter, advancedFilters, session.user?.id],
  );
  const pipelineFiltersActive = Boolean(query.trim()) || stageFilter !== 'all' || towerFilter !== 'all' || ownerFilter !== 'all'
    || JSON.stringify(advancedFilters) !== JSON.stringify(createDefaultAdvancedFilters());

  const setView = (next) => {
    setViewState(next);
    saveViewMode('pipeline', next);
    // "Ver archivadas" belongs to the table view; other views always show active records.
    if (next !== 'table') setArchivedView(false);
  };

  const setKpiYear = (next) => {
    setKpiYearState(next);
    savePipelineYear(next);
  };

  const setKpiDeliveryType = (next) => setAdvancedFilters((current) => ({ ...current, deliveryType: next }));

  const clearFilters = () => {
    setQuery('');
    setStageFilter('all');
    setTowerFilter('all');
    setOwnerFilter('all');
    setAdvancedFilters(createDefaultAdvancedFilters());
  };

  // Retired page ids (e.g. the old Oportunidades page) resolve to their new home and view.
  // A `filters` payload (e.g. from a report metric) replaces every CRM QE filter with it.
  const selectMasterTab = (tabId) => {
    setMasterTab(tabId);
    saveMasterDataTab(tabId);
  };

  // Applies one history entry to the screen without touching the browser history.
  const applyEntry = (entry) => {
    setPage(entry.page);
    if (entry.page === 'masterData' && entry.tab) selectMasterTab(entry.tab);
    if (entry.page === 'talents') setPeopleNavigation({ tab: entry.tab || DEFAULT_PEOPLE_TAB, trainingTab: entry.subtab || DEFAULT_TRAINING_TAB, ...(entry.context?.peopleFilter || {}), seq: (peopleNavigation?.seq || 0) + 1 });
    if (entry.page === 'projects') setProjectNavigation({ ...(entry.context?.projectFilter || {}), tab: entry.tab || DEFAULT_PROJECT_TAB, filter: entry.context?.projectFilter?.filter || entry.context?.projectFilter || {}, seq: (projectNavigation?.seq || 0) + 1 });
    if (entry.page === 'analytics') setAnalyticsNavigation({ tab: entry.tab || DEFAULT_REPORT_TAB, seq: (analyticsNavigation?.seq || 0) + 1 });
    if (entry.page === 'pipeline') {
      setQuery(entry.query || '');
      if (entry.filters) {
        setStageFilter(entry.filters.toolbar.stage);
        setTowerFilter(entry.filters.toolbar.tower);
        setOwnerFilter(entry.filters.toolbar.owner);
        setAdvancedFilters(entry.filters.advanced);
        setArchivedView(false);
      }
      if (entry.view) setView(entry.view);
    }
    setMobileNav(false);
  };
  // The popstate listener outlives every render, so it calls the latest applyEntry.
  const applyEntryRef = useRef(applyEntry);
  applyEntryRef.current = applyEntry;
  const navigateRef = useRef(null);
  const pageRef = useRef(page);
  pageRef.current = page;

  // Keeps URL, history.state and screen in sync from the very first load on.
  useEffect(() => {
    if (!parseNavigationState(window.history.state)) {
      window.history.replaceState(navigationState(INITIAL_NAVIGATION), '', navigationHash(INITIAL_NAVIGATION.page));
    }
    applyEntryRef.current(INITIAL_NAVIGATION);
    const onPopState = (event) => {
      const entry = parseNavigationState(event.state);
      // A foreign entry (another site, a hash-only jump) is not ours to apply.
      if (!entry) return;
      applyEntryRef.current(entry);
      setNavDepth(entry.depth);
    };
    // A hash typed into the address bar (or a same-page link) opens that page in this tab too.
    const onHashChange = () => {
      const target = parseNavigationHash(window.location.hash);
      if (!target || target === pageRef.current) return;
      const state = parseNavigationState(window.history.state);
      // Back/Forward already applied this page through popstate.
      if (state && state.page === target) return;
      navigateRef.current?.(target);
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  // One in-app navigation is one browser history entry, so Back and Forward restore the previous
  // screen (page, pipeline view, filters and search) exactly. Former master data page ids (e.g.
  // "clients" from a KPI or a report) resolve to their new home and view.
  const navigate = (nextPage, { view: requestedView = null, filters = null, statusFilter = null, query: requestedQuery = null, initiativeFilters = null, agreementFilters = null, peopleFilter = null, projectFilter = null, tab: requestedTab = null, subtab: requestedSubtab = null } = {}) => {
    const target = resolveNavigationTarget(nextPage, filters);
    if (target.page !== page) setResourcePreview(null);
    const nextView = requestedView || target.view;
    if (target.page === 'pipeline') setAdvancedFiltersOpen(false);
    else if (requestedQuery === null) setQuery('');
    // Reports may open a list already narrowed by status or search. Only an explicit payload
    // changes those values; plain navigation always lands on the unfiltered list.
    if (requestedQuery !== null) setQuery(requestedQuery);
    if (target.page === 'initiatives' || target.page === 'crossSelling') {
      const nextFilters = { ...(initiativeFilters || {}), ...(statusFilter ? { statusFilter } : {}) };
      setInitiativeNavigation(Object.keys(nextFilters).length ? { filters: nextFilters, statusFilter: nextFilters.statusFilter, seq: (initiativeNavigation?.seq || 0) + 1 } : null);
      setInitiativesArchivedView(false);
    }
    if (target.page === 'agreements') setAgreementNavigation(agreementFilters ? { filters: { ...agreementFilters }, seq: (agreementNavigation?.seq || 0) + 1 } : null);
    if (target.page === 'talents') setPeopleNavigation({ ...(peopleFilter || {}), tab: requestedTab || peopleFilter?.tab || DEFAULT_PEOPLE_TAB, trainingTab: requestedSubtab || peopleFilter?.trainingTab || DEFAULT_TRAINING_TAB, seq: (peopleNavigation?.seq || 0) + 1 });
    if (target.page === 'projects') setProjectNavigation({ ...(projectFilter || {}), tab: requestedTab || projectFilter?.tab || DEFAULT_PROJECT_TAB, filter: projectFilter?.filter || projectFilter || {}, seq: (projectNavigation?.seq || 0) + 1 });
    if (target.page === 'analytics') setAnalyticsNavigation({ tab: requestedTab || DEFAULT_REPORT_TAB, seq: (analyticsNavigation?.seq || 0) + 1 });
    const currentFilters = { toolbar: { stage: stageFilter, tower: towerFilter, owner: ownerFilter }, advanced: advancedFilters };
    // Before leaving, save the current screen as it is, so Back returns to it unchanged.
    const current = createNavigationEntry({
      page,
      view,
      tab: page === 'masterData' ? masterTab : page === 'talents' ? peopleNavigation?.tab : page === 'projects' ? projectNavigation?.tab : page === 'analytics' ? analyticsNavigation?.tab : null,
      subtab: page === 'talents' ? peopleNavigation?.trainingTab : null,
      context: page === 'projects' && projectNavigation ? { projectFilter: projectNavigation } : page === 'talents' && peopleNavigation ? { peopleFilter: peopleNavigation } : null,
      filters: currentFilters,
      query,
      depth: navDepth,
    });
    window.history.replaceState(navigationState(current), '', navigationHash(current.page));
    const entry = createNavigationEntry({
      page: target.page,
      view: target.page === 'pipeline' ? nextView || view : null,
      tab: requestedTab || target.tab || projectFilter?.tab || peopleFilter?.tab || (target.page === 'masterData' ? DEFAULT_MASTER_DATA_TAB : null),
      subtab: requestedSubtab || peopleFilter?.trainingTab || null,
      context: { ...(projectFilter ? { projectFilter } : {}), ...(peopleFilter ? { peopleFilter } : {}) },
      filters: target.page === 'pipeline' ? target.filters || currentFilters : null,
      query: target.page === 'pipeline' ? (target.filters ? '' : query) : '',
      depth: navDepth + 1,
    });
    applyEntry(entry);
    setNavDepth(entry.depth);
    window.history.pushState(navigationState(entry), '', navigationHash(entry.page));
  };
  navigateRef.current = navigate;

  const openTrainingNavigation = (tab, filter = {}) => {
    setTrainingNavigation((current) => ({ tab, filter: { ...filter }, seq: (current?.seq || 0) + 1 }));
    navigate('talents', { tab: 'training', subtab: tab, peopleFilter: { tab: 'training', trainingTab: tab, filter: { ...filter } } });
  };
  const openCertifications = (filter) => openTrainingNavigation('talentCertifications', filter);
  const openTrainingSection = (tab, filter = {}) => openTrainingNavigation(tab, filter);

  // Visible "Back": only walks in-app history, never out of the application.
  const goBack = () => {
    if (canNavigateBack({ depth: navDepth })) window.history.back();
  };

  const backToResources = () => {
    if (canNavigateBack({ depth: navDepth })) window.history.back();
    else navigate('resources');
  };

  const reloadOpportunities = () => {
    listOpportunities()
      .then(({ opportunities: list }) => {
        setOpportunities(Array.isArray(list) ? list : []);
        setOppState('ready');
      })
      .catch((err) => {
        if (err?.status === 401) setSession({ status: 'anonymous', user: null });
      });
    listInitiatives().then(({ initiatives: list }) => setInitiatives(Array.isArray(list) ? list : [])).catch((err) => {
      if (err?.status === 401) setSession({ status: 'anonymous', user: null });
    });
  };

  const moveBoardCard = async (record, stageId) => {
    if (!record || record.stage === stageId) return;
    const isInitiative = record.entityType === 'initiative';
    const currentRecords = isInitiative ? initiatives : opportunities;
    const setRecords = isInitiative ? setInitiatives : setOpportunities;
    const previous = currentRecords;
    setRecords((current) => moveOpportunityToStage(current, record.id, stageId));
    const stage = (isInitiative ? initiativeStages : stages).find((item) => item.id === stageId);
    try {
      const result = isInitiative
        ? await updateInitiative(record.id, { stage: stageId })
        : await updateOpportunity(record.id, { stage: stageId });
      const saved = isInitiative ? result.initiative : result.opportunity;
      setRecords((current) => current.map((item) => (item.id === record.id ? saved : item)));
      showNotice(`«${record.title}» movida a ${stage?.label ?? stageId}.`);
    } catch (err) {
      setRecords(previous);
      showNotice(err?.message || 'No se pudo mover la tarjeta.', 'error');
    }
  };

  const archiveRecord = async (record) => {
    const isInitiative = record.entityType === 'initiative';
    const typeLabel = isInitiative ? 'iniciativa' : 'oportunidad';
    if (!window.confirm(`¿Archivar la ${typeLabel} «${record.title}»? Se ocultará del tablero activo y podrás restaurarla con todo su historial.`)) return false;
    try {
      if (isInitiative) {
        await archiveInitiative(record.id);
        setInitiatives((current) => removeInitiative(current, record.id));
      } else {
        await archiveOpportunity(record.id);
        setOpportunities((current) => current.filter((item) => item.id !== record.id));
      }
      showNotice(`Se archivó la ${typeLabel} «${record.title}».`);
      return true;
    } catch (err) {
      showNotice(err?.message || `No se pudo archivar la ${typeLabel}.`, 'error');
      return false;
    }
  };

  // Physical delete: the server refuses (409) while other records still reference it.
  const deleteRecord = async (record) => {
    const isInitiative = record.entityType === 'initiative';
    const typeLabel = isInitiative ? 'iniciativa' : 'oportunidad';
    if (!window.confirm(`¿Eliminar definitivamente la ${typeLabel} «${record.title}»? Se borrarán también su historial, acciones y enlaces. Esta acción no se puede deshacer.`)) return false;
    try {
      if (isInitiative) {
        await deleteInitiative(record.id);
        setInitiatives((current) => removeInitiative(current, record.id));
        setArchivedInitiatives((current) => removeInitiative(current, record.id));
      } else {
        await deleteOpportunity(record.id);
        setOpportunities((current) => current.filter((item) => item.id !== record.id));
        setArchivedOpportunities((current) => current.filter((item) => item.id !== record.id));
        // Its source initiative lists generated opportunities: refresh it.
        if (record.initiativeId) listInitiatives().then(({ initiatives: list }) => setInitiatives(Array.isArray(list) ? list : [])).catch(() => {});
      }
      showNotice(`Se eliminó la ${typeLabel} «${record.title}».`, 'destructive-success');
      return true;
    } catch (err) {
      showNotice(err?.message || `No se pudo eliminar la ${typeLabel}.`, 'error');
      return false;
    }
  };

  const loadArchivedOpportunities = async () => {
    setArchivedLoading(true);
    try {
      const { opportunities: list } = await listArchivedOpportunities();
      setArchivedOpportunities(Array.isArray(list) ? list : []);
    } catch (err) {
      showNotice(err?.message || 'No se pudieron cargar las oportunidades archivadas.', 'error');
    } finally {
      setArchivedLoading(false);
    }
  };

  const toggleArchivedView = () => {
    const next = !archivedView;
    setArchivedView(next);
    if (next) loadArchivedOpportunities();
  };

  const restoreArchivedOpportunity = async (record) => {
    try {
      const { opportunity } = await restoreOpportunity(record.id);
      setArchivedOpportunities((current) => current.filter((item) => item.id !== opportunity.id));
      setOpportunities((current) => [opportunity, ...current]);
      showNotice(`Se restauró la oportunidad «${opportunity.title}».`);
    } catch (err) {
      showNotice(err?.message || 'No se pudo restaurar la oportunidad.', 'error');
    }
  };

  const loadArchivedInitiatives = async () => {
    setInitiativesArchivedLoading(true);
    try {
      const { initiatives: list } = await listArchivedInitiatives();
      setArchivedInitiatives(Array.isArray(list) ? list : []);
    } catch (err) {
      showNotice(err?.message || 'No se pudieron cargar las iniciativas archivadas.', 'error');
    } finally {
      setInitiativesArchivedLoading(false);
    }
  };

  const toggleInitiativesArchivedView = () => {
    const next = !initiativesArchivedView;
    setInitiativesArchivedView(next);
    if (next) loadArchivedInitiatives();
  };

  const restoreArchivedInitiative = async (record) => {
    try {
      const { initiative } = await restoreInitiative(record.id);
      setArchivedInitiatives((current) => removeInitiative(current, initiative.id));
      setInitiatives((current) => addInitiative(current, initiative));
      showNotice(`Se restauró la iniciativa «${initiative.title}».`);
    } catch (err) {
      showNotice(err?.message || 'No se pudo restaurar la iniciativa.', 'error');
    }
  };

  const saveOpportunity = async (record) => {
    setSaving(true);
    setSaveError('');
    try {
      const isExisting = opportunities.some((item) => item.id === record.id);
      const payload = {
        title: record.title,
        account: record.account,
        amount: record.amount,
        stage: record.stage,
        tower: record.tower,
        owner: record.owner,
        due: record.due,
        tags: record.tags || [],
        number: record.number || '',
        clientId: record.clientId || '',
        towerId: record.towerId || '',
        ownerId: record.ownerId || '',
        bidManagerId: record.bidManagerId || '',
        qaPercent: Number(record.qaPercent || 0),
        closureReason: record.closureReason || '',
        origin: record.origin || '',
        probability: record.probability === '' || record.probability === null ? null : Number(record.probability),
        resolutionDate: record.resolutionDate || '',
        nextMilestone: record.nextMilestone || '',
        nextMilestoneDate: record.nextMilestoneDate || '',
        deliveryType: record.deliveryType || '',
        nextActionDate: record.nextActionDate || '',
        deliveryDeadline: record.deliveryDeadline || '',
        startDate: record.startDate || '',
        endDate: record.endDate || '',
        aiScore: record.aiScore ?? null,
        reusable: Boolean(record.reusable),
        reusableReason: record.reusable ? record.reusableReason || '' : '',
        marketScope: record.marketScope || '',
        contractType: record.contractType || '',
        serviceType: record.serviceType || '',
        addedValue: record.addedValue || '',
        servicesAddedValue: record.servicesAddedValue || '',
        need: record.need || '',
        initiativeId: record.initiativeId || '',
        outcome: record.outcome || '',
        pep: record.pep || '',
        opportunityType: record.opportunityType || '',
        registryId: record.registryId || '',
        assignedUserId: record.assignedUserId || '',
        towerIds: record.towerIds || [],
        lobIds: record.lobIds || [],
        serviceIds: record.serviceIds || [],
        links: record.links || [],
      };
      const existingRecord = isExisting ? opportunities.find((item) => item.id === record.id) : null;
      if (existingRecord && !hasRecordChanges(existingRecord, payload)) {
        setEditing(null);
        setSaveError('');
        return;
      }
      // Only the explicit "Crear oportunidad" flow from an initiative completes it (server-side).
      const sourceInitiativeId = !isExisting ? editing?.convertFromInitiativeId : '';
      let opportunity;
      if (isExisting && record.id) {
        ({ opportunity } = await updateOpportunity(record.id, payload));
      } else if (sourceInitiativeId) {
        const result = await convertInitiative(sourceInitiativeId, payload);
        opportunity = result.opportunity;
        setInitiatives((current) => current.map((item) => (item.id === result.initiative.id ? result.initiative : item)));
      } else {
        ({ opportunity } = await createOpportunity(payload));
      }
      setOpportunities((current) => {
        const idx = current.findIndex((item) => item.id === opportunity.id);
        if (idx === -1) return [opportunity, ...current];
        const next = current.slice();
        next[idx] = opportunity;
        return next;
      });
      setHistoryRefresh((value) => value + 1);
      if (opportunity.initiativeId || record.initiativeId) {
        listInitiatives().then(({ initiatives: list }) => setInitiatives(Array.isArray(list) ? list : [])).catch(() => {});
      }
      setEditing(null);
      if (sourceInitiativeId) {
        // Show the new opportunity on the pipeline Kanban, with no filter hiding it.
        clearFilters();
        setView('kanban');
        navigate('pipeline');
        showNotice(`Oportunidad ${opportunity.id} creada. La iniciativa se ha marcado como completada.`);
      } else {
        showNotice('Oportunidad guardada correctamente.');
      }
    } catch (err) {
      const message = err?.message || 'No se pudo guardar la oportunidad.';
      setSaveError(message);
      showNotice(message, 'error');
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const saveMaster = async (kind, record) => {
    const existing = Boolean(record.id);
    const collection = { clients, towers, services, lobs, people }[kind] || [];
    const current = existing ? collection.find((item) => item.id === record.id) : null;
    if (current && !hasRecordChanges(current, record)) {
      setMasterEditing(null);
      return current;
    }
    try {
      const fn = {
        clients: existing ? updateClient : createClient,
        towers: existing ? updateTower : createTower,
        services: existing ? updateService : createService,
        lobs: existing ? updateLob : createLob,
        people: existing ? updatePerson : createPerson,
      }[kind];
      const result = await fn(...(existing ? [record.id, record] : [record]));
      const saved = result.record;
      const setter = { clients: setClients, towers: setTowers, services: setServices, lobs: setLobs, people: setPeople }[kind];
      setter((current) => existing ? current.map((item) => item.id === saved.id ? saved : item) : [...current, saved]);
      setMasterEditing(null);
      showNotice('Registro guardado correctamente.');
      return saved;
    } catch (err) {
      showNotice(err?.message || 'No se pudo guardar el registro.', 'error');
      throw err;
    }
  };

  const deactivateMaster = async (kind, record) => {
    const fn = { clients: deactivateClient, services: deactivateService, lobs: deactivateLob, people: deactivatePerson }[kind];
    try {
      const { record: saved } = await fn(record.id);
      const setter = { clients: setClients, services: setServices, lobs: setLobs, people: setPeople }[kind];
      setter((current) => current.map((item) => item.id === saved.id ? saved : item));
      showNotice('Registro desactivado. Sus vínculos se mantienen.');
    } catch (err) {
      showNotice(err?.message || 'No se pudo desactivar el registro.', 'error');
    }
  };

  // Physical delete of a master record; the server answers 409 naming what still references it.
  const deleteMaster = async (kind, record) => {
    const label = { clients: 'el cliente', towers: 'la tower', services: 'el servicio', lobs: 'la LoB', people: 'el responsable' }[kind];
    if (!window.confirm(`¿Eliminar definitivamente ${label} «${record.name}»? Esta acción no se puede deshacer.`)) return;
    try {
      const fn = { clients: deleteClient, towers: deleteTower, services: deleteService, lobs: deleteLob, people: deletePerson }[kind];
      await fn(record.id);
      const setter = { clients: setClients, towers: setTowers, services: setServices, lobs: setLobs, people: setPeople }[kind];
      setter((current) => current.filter((item) => item.id !== record.id));
      showNotice('Registro eliminado correctamente.', 'destructive-success');
    } catch (err) {
      showNotice(err?.message || 'No se pudo eliminar el registro.', 'error');
    }
  };

  // The selected year falls back to the default when it no longer exists (e.g. just deleted).
  const activeServiceYear = yearNumbers(serviceYears.years).includes(selectedServiceYear)
    ? selectedServiceYear
    : defaultServiceYear(serviceYears.years, serviceYears.currentYear);

  const reloadServiceCatalog = async () => {
    const [yearResult, serviceResult] = await Promise.all([listServiceYears(), listServices()]);
    setServiceYears({ years: yearResult.years || [], currentYear: yearResult.currentYear ?? new Date().getFullYear() });
    setServices(serviceResult.records || []);
  };

  const saveServiceYear = async ({ year, copyFromYear }) => {
    try {
      const result = await createServiceYear({ year, ...(copyFromYear ? { copyFromYear } : {}) });
      await reloadServiceCatalog();
      setSelectedServiceYear(year);
      setCreatingServiceYear(false);
      showNotice(copyFromYear
        ? `Ejercicio ${year} creado con ${result.created} ${result.created === 1 ? 'servicio copiado' : 'servicios copiados'} de ${copyFromYear}.`
        : `Ejercicio ${year} creado.`);
    } catch (err) {
      showNotice(err?.message || 'No se pudo crear el ejercicio.', 'error');
      throw err;
    }
  };

  // Physical delete of a whole fiscal year; the server rejects years that still have services.
  const removeServiceYear = async (year) => {
    if (!window.confirm(`¿Eliminar definitivamente el ejercicio ${year}? Esta acción no se puede deshacer.`)) return;
    try {
      await deleteServiceYear(year);
      await reloadServiceCatalog();
      setSelectedServiceYear(null);
      showNotice(`Ejercicio ${year} eliminado correctamente.`, 'destructive-success');
    } catch (err) {
      showNotice(err?.message || 'No se pudo eliminar el ejercicio.', 'error');
    }
  };

  const removeAgreement = async (record) => {
    if (!window.confirm(`¿Eliminar definitivamente el acuerdo marco «${record.title}»? Esta acción no se puede deshacer.`)) return;
    try {
      await deleteAgreement(record.id);
      setAgreements((current) => current.filter((item) => item.id !== record.id));
      showNotice('Acuerdo marco eliminado correctamente.', 'destructive-success');
    } catch (err) {
      showNotice(err?.message || 'No se pudo eliminar el acuerdo marco.', 'error');
    }
  };

  const saveInitiative = async (record) => {
    try {
      const current = record.id ? initiatives.find((item) => item.id === record.id) : null;
      if (current && !hasRecordChanges(current, record)) {
        setEditingInitiative(null);
        return;
      }
      const { initiative } = record.id ? await updateInitiative(record.id, record) : await createInitiative(record);
      setInitiatives((current) => record.id ? current.map((item) => item.id === initiative.id ? initiative : item) : [initiative, ...current]);
      setEditingInitiative(null);
      showNotice('Iniciativa guardada correctamente.');
    } catch (err) {
      showNotice(err?.message || 'No se pudo guardar la iniciativa.', 'error');
      throw err;
    }
  };

  const unlinkOpportunityFromInitiative = async (initiative, opportunity) => {
    try {
      const result = await unlinkInitiativeOpportunity(initiative.id, opportunity.id);
      setInitiatives((current) => current.map((item) => item.id === result.initiative.id ? result.initiative : item));
      setEditingInitiative((current) => current?.id === result.initiative.id ? result.initiative : current);
      setOpportunities((current) => current.map((item) => item.id === result.opportunity.id ? result.opportunity : item));
      setArchivedOpportunities((current) => current.map((item) => item.id === result.opportunity.id ? result.opportunity : item));
      showNotice(`Se desvinculó «${opportunity.title}» de la iniciativa «${initiative.title}».`);
      return result;
    } catch (err) {
      showNotice(err?.message || 'No se pudo desvincular la oportunidad.', 'error');
      throw err;
    }
  };

  // "Crear oportunidad": persist the pending initiative edits first (a failure aborts and
  // surfaces in the dialog), then open the prefilled opportunity form in conversion mode.
  // The initiative is completed only when that opportunity is saved; cancelling leaves it as is.
  const startOpportunityFromInitiative = async (record) => {
    try {
      const { initiative } = await updateInitiative(record.id, record);
      setInitiatives((current) => current.map((item) => (item.id === initiative.id ? initiative : item)));
      setEditingInitiative(null);
      setEditing({ ...buildOpportunityPrefill(initiative, clients, services, serviceYears.currentYear), convertFromInitiativeId: initiative.id });
    } catch (err) {
      showNotice(err?.message || 'No se pudo preparar la oportunidad a partir de la iniciativa.', 'error');
      throw err;
    }
  };

  const saveAgreement = async (record) => {
    try {
      const current = record.id ? agreements.find((item) => item.id === record.id) : null;
      if (current && !hasRecordChanges(current, record)) {
        setEditingAgreement(null);
        return;
      }
      const { agreement } = record.id ? await updateAgreement(record.id, record) : await createAgreement(record);
      setAgreements((current) => record.id ? current.map((item) => item.id === agreement.id ? agreement : item) : [agreement, ...current]);
      setEditingAgreement(null);
      showNotice('Acuerdo marco guardado correctamente.');
    } catch (err) {
      showNotice(err?.message || 'No se pudo guardar el acuerdo marco.', 'error');
      throw err;
    }
  };

  const markAllRead = async () => {
    const previous = notifications;
    setNotifications((current) => ({ items: markNotificationsRead(current.items, null, new Date().toISOString()), unreadCount: 0 }));
    try {
      await markAllNotificationsRead();
    } catch (err) {
      setNotifications(previous);
      showNotice(err?.message || 'No se pudieron marcar las notificaciones como leídas.', 'error');
    }
  };

  // Marks the notification read, then opens its record on its page with fresh data.
  const openNotification = async (notification) => {
    if (!notification.readAt) {
      setNotifications((current) => ({
        items: markNotificationsRead(current.items, [notification.id], new Date().toISOString()),
        unreadCount: Math.max(0, current.unreadCount - 1),
      }));
      markNotificationRead(notification.id).catch(() => refreshNotifications());
    }
    if (!notificationTargetPage(notification.entityType)) return;
    setCommentsFocus(notification.kind === 'mention' ? `${notification.entityType}:${notification.entityId}` : '');
    await openRecord(notification.entityType, notification.entityId, { missingMessage: 'El registro de esta notificación ya no existe o está archivado.' });
  };

  // Opens a record's dialog with fresh data. By default it also goes to the page that lists it;
  // the calendar keeps its own page (`stay: true`) and only opens the dialog on top.
  const openRecord = async (entityType, entityId, { stay = false, missingMessage = 'El registro ya no existe o está archivado.' } = {}) => {
    const targetPage = notificationTargetPage(entityType);
    if (!targetPage) return;
    const missing = () => showNotice(missingMessage, 'error');
    try {
      if (entityType === 'opportunity') {
        const { opportunities: list } = await listOpportunities();
        setOpportunities(Array.isArray(list) ? list : []);
        const record = (list || []).find((item) => item.id === entityId);
        if (!record) { missing(); return; }
        // Opportunities are managed in the CRM QE table view.
        if (!stay) navigate(targetPage, { view: 'table' });
        setEditing(record);
      } else if (entityType === 'initiative') {
        const { initiatives: list } = await listInitiatives();
        setInitiatives(Array.isArray(list) ? list : []);
        const record = (list || []).find((item) => item.id === entityId);
        if (!record) { missing(); return; }
        if (!stay) navigate(targetPage);
        setEditingInitiative(record);
      } else if (entityType === 'delivery_project') {
        const { records: list } = await listOperationRecords('delivery-projects');
        const record = (list || []).find((item) => item.id === entityId);
        if (!record) { missing(); return; }
        if (!stay) navigate(targetPage, { projectFilter: { tab: 'deliveryProjects', recordId: entityId } });
        else navigate(targetPage, { projectFilter: { tab: 'deliveryProjects', recordId: entityId } });
      } else {
        const { agreements: list } = await listAgreements();
        setAgreements(Array.isArray(list) ? list : []);
        const record = (list || []).find((item) => item.id === entityId);
        if (!record) { missing(); return; }
        if (!stay) navigate(targetPage);
        setEditingAgreement(record);
      }
    } catch (err) {
      if (err?.status === 401) setSession({ status: 'anonymous', user: null });
      else showNotice(err?.message || 'No se pudo abrir el registro.', 'error');
    }
  };

  // Bumped whenever an action changes a record's "Fecha próxima acción", so the calendar reloads
  // its scheduled actions; the record lists get the new date in place.
  const [actionsVersion, setActionsVersion] = useState(0);
  const syncNextActionDate = (setter) => (id, nextActionDate) => {
    setter((current) => current.map((item) => (item.id === id ? { ...item, nextActionDate } : item)));
    setActionsVersion((count) => count + 1);
  };

  const openCalendarEvent = (event) => {
    setCommentsFocus('');
    setPendingCertificationTarget(null);
    // Assignment end dates open People on the Asignaciones tab.
    if (event.type === 'assignment') {
      savePeopleTab('assignments');
      navigate('talents', { peopleFilter: assignmentCalendarNavigation(event.recordId) });
      return;
    }
    // Delivery project actions and milestones open the exact project on Proyectos > Proyectos.
    const projectId = event.recordId || event.projectId || (event.entityType === 'delivery_project' ? event.entityId : '');
    if (projectId && (event.type === 'project' || event.type === 'project_milestone' || event.entityType === 'delivery_project')) {
      saveProjectTab('deliveryProjects');
      navigate('projects', { projectFilter: { tab: 'deliveryProjects', recordId: projectId } });
      return;
    }
    // Certification renewals open People on the Certificaciones por talento tab and edit that exact record.
    if (event.type === 'certification') {
      savePeopleTab('training');
      saveTrainingTab('talentCertifications');
      setPendingCertificationTarget({ talentId: event.talentId || '', certificationId: event.certificationId || event.recordId || '' });
      navigate('talents');
      return;
    }
    if (event.type === 'training_plan') {
      openTrainingSection('trainingPlan', event.recordId ? { recordIds: [event.recordId] } : {});
      return;
    }
    // Action and agreement end events open the record they belong to.
    openRecord(event.entityType || event.type, event.recordId, { stay: event.entityType !== 'delivery_project' });
  };

  const handleAuthenticated = (user) => {
    setSession({ status: 'authenticated', user });
  };

  const handleLogout = async () => {
    setSession({ status: 'anonymous', user: null });
    setOpportunities([]);
    setNotifications({ items: [], unreadCount: 0 });
    setUsers([]);
    setOppState('loading');
    // The signed-out screen always reopens on the first page, with a clean history entry.
    const resetEntry = createNavigationEntry({});
    setPage(resetEntry.page);
    setNavDepth(resetEntry.depth);
    window.history.replaceState(navigationState(resetEntry), '', navigationHash(resetEntry.page));
    try {
      await logout();
    } catch {
      // The local session has already ended, so a network error cannot keep the UI authenticated.
    }
  };

  useEffect(() => {
    if (session.status !== 'authenticated') return undefined;
    return watchSessionActivity({
      target: window,
      onExpire: () => { void handleLogout(); },
      onActivity: () => { recordSessionActivity().catch((error) => { if (error?.status === 401) void handleLogout(); }); },
    });
  }, [session.status]);

  if (session.status === 'loading') {
    return (
      <div className="boot-screen">
        <img className="brand-logo" src="/logo-seidor.jpeg" alt="SEIDOR" />
        <p>Cargando…</p>
      </div>
    );
  }

  if (session.status === 'anonymous') {
    return <AuthScreen onAuthenticated={handleAuthenticated} version={appVersion} />;
  }

  const user = session.user;
  // An account created or reset by an administrator must choose its own password before using the app.
  if (user.mustChangePassword) {
    return <ForcedPasswordChange user={user} version={appVersion} onLogout={handleLogout} onChanged={async () => {
      try {
        const result = await getMe();
        setSession({ status: 'authenticated', user: result.user });
      } catch {
        setSession({ status: 'authenticated', user: { ...user, mustChangePassword: false } });
      }
      showNotice('Contraseña actualizada correctamente.');
    }} />;
  }
  // Menu, pages and actions follow the profile permissions; the server enforces the same rules.
  const permissions = user.permissions || null;
  const can = (moduleId, action = 'view') => (!user.limited || action === 'view') && (!permissions || hasPermission(permissions, moduleId, action));
  const navGroups = permissions ? filterNavGroups(NAV_GROUPS, permissions) : NAV_GROUPS;
  const pageAllowed = !permissions || canViewPage(permissions, page);
  const pageModuleList = pageModules(page);
  const pageScope = pageModuleList && pageModuleList.length === 1 ? pageModuleList[0] : null;
  const activePage = page === 'home' ? 'home' : page;
  const [baseTitle, baseSubtitle] = pageTitles[activePage] || pageTitles.pipeline;
  const title = page === 'users' ? (usersAdminTab === 'users' ? 'Usuarios' : 'Perfiles y permisos') : (RESOURCE_PAGES[page] ? resourceCatalog.builtins?.[page]?.title || baseTitle : baseTitle);
  const subtitle = page === 'users'
    ? usersAdminTab === 'users' ? 'Cuentas de acceso, perfiles y asignaciones explícitas a personas y equipos.' : 'Matriz de permisos y alcances aplicados en el servidor.'
    : baseSubtitle;
  // The master data kind (former page id) whose "Nuevo …" button the heading shows.
  const masterKind = page === 'masterData' ? masterTab : null;
  const staticResource = RESOURCE_PAGES[page] || null;
  const staticOverride = staticResource ? resourceCatalog.builtins?.[page] : null;
  const resourcePage = staticResource && !staticOverride?.hidden ? {
    ...staticResource,
    label: staticOverride?.title || staticResource.label,
    href: staticResource.href ? (staticOverride?.url || staticResource.href) : undefined,
    previewSrc: staticOverride?.replaced ? `/api/resources/builtins/${encodeURIComponent(page)}/preview` : null,
  } : null;
  // The Delivery-type selector feeds every KPI collection, not just the cards: records
  // without a delivery type follow the same rule as the advanced card filter.
  const kpiDeliveryType = advancedFilters.deliveryType;
  const kpiRecords = (records) => (records || []).filter((item) => matchesDeliveryType(item, kpiDeliveryType));
  const kpiOpportunities = kpiRecords(opportunities);
  const kpiInitiatives = kpiRecords(initiatives);
  const kpiAgreements = kpiRecords(agreements);
  const kpiProjects = kpiRecords(deliveryProjects);
  const kpiYears = availableYears([kpiOpportunities, kpiInitiatives, kpiAgreements, kpiProjects], serviceYears.currentYear, kpiYear);
  const visibleClientActivity = {
    opportunities: applyPipelineFilters(opportunities),
    initiatives: applyPipelineFilters(initiatives),
    agreements: applyPipelineFilters(agreements),
  };
  const kpis = {
    ...computePipelineKpis({ opportunities: kpiOpportunities, initiatives: kpiInitiatives, agreements: kpiAgreements, projects: kpiProjects }, kpiYear),
    activeClients: countReferencedClients(visibleClientActivity, kpiYear),
  };
  // Sidebar badges: active records only (completed initiatives, closed opportunities and archived ones excluded).
  const navCounts = {
    initiatives: initiatives.filter(isActiveInitiative).length,
    pipeline: opportunities.filter(isActiveOpportunity).length,
    projects: countActiveDeliveryProjects(deliveryProjects),
    crossSelling: initiatives.filter((item) => isActiveInitiative(item) && ['Cross-selling', 'cross_selling'].includes(item.category)).length,
    agreements: agreements.filter((item) => !item.archivedAt && (!item.status || item.status === 'active')).length,
  };
  const showingArchivedOpportunities = view === 'table' && archivedView;
  const pipelineResultCount = view === 'kanban'
    ? advancedFilteredPipelineCards.length
    : showingArchivedOpportunities ? filteredArchivedOpportunities.length : filteredPipelineOpportunities.length;

  const renderSecondaryPage = (pageId) => <SecondaryPage page={pageId} title={title} subtitle={subtitle} onCreateAgreement={() => setEditingAgreement({})} onQueryChange={setQuery} clients={clients} towers={towers} services={services} serviceYears={serviceYears} activeServiceYear={activeServiceYear} onSelectServiceYear={setSelectedServiceYear} onNewServiceYear={() => setCreatingServiceYear(true)} onDeleteYear={removeServiceYear} lobs={lobs} people={people} initiatives={initiatives} agreements={agreements} agreementNavigation={agreementNavigation} query={query} onNavigate={navigate} user={user} homeKpis={kpis} kpiYear={kpiYear} kpiYears={kpiYears} kpiDeliveryType={kpiDeliveryType} onKpiYearChange={setKpiYear} onKpiDeliveryTypeChange={setKpiDeliveryType} opportunityBreakdownOpen={opportunityBreakdownOpen} onToggleOpportunityBreakdown={() => setOpportunityBreakdownOpen((open) => !open)} opportunities={opportunities} deliveryProjects={deliveryProjects} actionsVersion={actionsVersion} onOpenEvent={openCalendarEvent} onOpenTrainingSection={openTrainingSection} onLogout={handleLogout} onChangePassword={() => setChangingPassword(true)} onEditInitiative={setEditingInitiative} onEditMaster={(kind, record) => setMasterEditing({ kind, ...record })} onDeactivateMaster={deactivateMaster} onDeleteMaster={deleteMaster} onEditAgreement={setEditingAgreement} onDeleteAgreement={removeAgreement} />;

  return (
    <PermissionsProvider permissions={permissions} scopes={user.scopes} limited={user.limited}>
    <div className={`app-shell page-${page}`}>
      <aside className={`sidebar${mobileNav ? ' sidebar-open' : ''}`} aria-label="Navegación principal">
        <div className="brand"><img className="brand-logo" src="/logo-seidor.jpeg" alt="SEIDOR" /><span className="brand-name">{APP_NAME}</span></div>
        <button type="button" className={`workspace-label workspace-toggle${operationsCollapsed ? '' : ' expanded'}`} onClick={() => setOperationsCollapsed((collapsed) => !collapsed)} aria-expanded={!operationsCollapsed} aria-controls="nav-group-operations">
          Gestión <Icon name="chevron" size={13} />
        </button>
        <nav className="side-nav">
          {navGroups.map((group, groupIndex) => <div key={group.id} id={`nav-group-${group.id}`} className={`nav-group nav-group-${group.id}${group.label || groupIndex > 0 ? ' nav-group-labeled' : ''}`} role="group" aria-labelledby={group.label ? `nav-group-${group.id}-label` : undefined}>
            {group.label && <div className="nav-group-label" id={`nav-group-${group.id}-label`}>{group.label}</div>}
            {(group.id === 'operations' && operationsCollapsed ? [] : group.items).map((item) => item.href
              ? <a key={item.id} className="nav-item nav-item-external" href={item.href} target="_blank" rel="noopener noreferrer">
                <Icon name={item.icon} size={18} /><span>{item.label}</span><span className="sr-only"> (se abre en una pestaña nueva)</span>
              </a>
              : <button key={item.id} className={`nav-item${page === item.id ? ' selected' : ''}`} onClick={() => navigate(item.id)} aria-current={page === item.id ? 'page' : undefined}>
              <Icon name={item.icon} size={18} /><span>{item.label}</span>{navCounts[item.id] !== undefined && <span className="nav-count">{navCounts[item.id]}</span>}
            </button>)}
          </div>)}
        </nav>
        <div className="sidebar-footer"><span className="footer-dot" /> {APP_NAME} <span className="footer-version">{appVersion ? `v${appVersion}` : ''}</span></div>
      </aside>
      {mobileNav && <button className="nav-backdrop" aria-label="Cerrar navegación" onClick={() => setMobileNav(false)} />}

      <main className="main-area">
        <header className="topbar">
          <button className="mobile-menu icon-button" aria-label="Abrir navegación" onClick={() => setMobileNav(true)}><Icon name="list" /></button>
          {canNavigateBack({ depth: navDepth }) && <button type="button" className="button button-secondary back-button" onClick={goBack} aria-label="Volver a la vista anterior"><Icon name="back" size={16} /> <span>Volver</span></button>}
          <div className="breadcrumbs">{page === 'users' ? <><span>Configuración</span><Icon name="chevron" size={14} /><strong>Usuarios y perfiles</strong></> : <><span>SEIDOR</span><Icon name="chevron" size={14} /><strong>{title}</strong></>}</div>
          {!['pipeline', 'initiatives', 'crossSelling', 'agreements', 'projects'].includes(page) && <label className="global-search"><Icon name="search" size={17} /><span className="sr-only">Buscar en {APP_NAME}</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar cliente, oportunidad, ICRM..." /><kbd>⌘ K</kbd></label>}
          <NotificationBell notifications={notifications.items} unreadCount={notifications.unreadCount} onOpen={openNotification} onMarkAllRead={markAllRead} />
          <div className="user-menu">
            <Avatar name={user.name} />
            <span><strong>{user.name}</strong><small>{user.email}</small></span>
          </div>
          <button className="button button-secondary topbar-logout" onClick={handleLogout} aria-label="Cerrar sesión">
            <Icon name="close" size={16} /> <span>Cerrar sesión</span>
          </button>
        </header>

        <div className="content-wrap">
           {!['pipeline', 'initiatives', 'crossSelling', 'agreements', 'projects'].includes(page) && <div className="page-heading">
             <div><div className="eyebrow"><span className="eyebrow-dot" /> ESPAÑA <span className="eyebrow-divider">/</span> QUALITY ENGINEERING</div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
              <div className="heading-actions">{pageAllowed && masterKind && can('masterData', 'edit') && <button className="button button-primary" onClick={() => setMasterEditing(masterKind === 'services' ? { kind: masterKind, year: activeServiceYear } : { kind: masterKind })} disabled={masterKind === 'services' && activeServiceYear === null}><Icon name="plus" size={17} /> {{ clients: 'Nuevo cliente', towers: 'Nueva tower', services: 'Nuevo servicio', lobs: 'Nueva LoB', people: 'Nuevo responsable' }[masterKind]}</button>}{resourcePage && <a className="button button-secondary" href={resourcePage.previewSrc || resourcePage.href || resourcePage.resource} target="_blank" rel="noopener noreferrer"><Icon name="external" size={16} /> Abrir en una pestaña nueva</a>}{page === 'resources' && resourcePreview && <a className="button button-secondary" href={`/api/resources/previews/${encodeURIComponent(resourcePreview.id)}`} target="_blank" rel="noopener noreferrer"><Icon name="external" size={16} /> Abrir en una pestaña nueva</a>}</div>
           </div>}

          <ModuleScope module={pageScope}>
          {!pageAllowed ? <UnauthorizedPage onHome={() => navigate('home')} />
           : page === 'pipeline' ? <>
              <PageHeader title={title} subtitle={subtitle} countLabel={`${pipelineResultCount} ${view === 'kanban' ? 'registros encontrados' : showingArchivedOpportunities ? 'oportunidades archivadas encontradas' : 'oportunidades encontradas'}`}
                actions={<><ViewSwitch value={view} onChange={setView} />{can('opportunities', 'edit') && <button className="button button-primary" onClick={() => setEditing({})}><Icon name="plus" size={18} /> Nueva oportunidad</button>}</>} />
             <KpiControls kpiYear={kpiYear} kpiYears={kpiYears} deliveryType={kpiDeliveryType} onYearChange={setKpiYear} onDeliveryTypeChange={setKpiDeliveryType} />
              <PipelineKpiCards kpis={kpis} kpiYear={kpiYear} kpiDeliveryType={kpiDeliveryType} onNavigate={navigate} opportunityBreakdownOpen={opportunityBreakdownOpen} onToggleOpportunityBreakdown={() => setOpportunityBreakdownOpen((open) => !open)} />
             <div className="pipeline-toolbar">
             <div className="toolbar-controls">
                <SearchBox value={query} onChange={setQuery} label="Buscar oportunidades e iniciativas" placeholder="Buscar oportunidades…" />
                 <label className="filter-select"><span className="sr-only">Filtrar por etapa</span><Icon name="filter" size={15} /><select value={stageFilter} onChange={(event) => setStageFilter(event.target.value)}><option value="all">Todas las etapas</option>{stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.label}</option>)}</select></label>
                 <label className="filter-select"><span className="sr-only">Filtrar por torre</span><select value={towerFilter} onChange={(event) => setTowerFilter(event.target.value)}><option value="all">Todas las Towers</option>{towers.map((tower) => <option key={tower.id} value={tower.name}>{tower.name}</option>)}</select></label>
                 <label className="filter-select owner-filter"><span className="sr-only">Filtrar por responsable</span><select value={ownerFilter} onChange={(event) => setOwnerFilter(event.target.value)}><option value="all">Todos los responsables</option>{owners.map((owner) => <option key={owner}>{owner}</option>)}</select></label>
                 <button type="button" className="advanced-filter-toggle" aria-expanded={advancedFiltersOpen} aria-controls="advanced-filters-panel" onClick={() => setAdvancedFiltersOpen((open) => !open)}><Icon name="filter" size={15} /> Filtros avanzados</button>
                 {view === 'table' && <button type="button" className="button button-secondary" onClick={toggleArchivedView} aria-pressed={archivedView}>{archivedView ? 'Ver activas' : 'Ver archivadas'}</button>}
                 {(pipelineFiltersActive || advancedFiltersOpen) && <button type="button" className="clear-filters-button" onClick={clearFilters}>Limpiar filtros</button>}
               </div>
             </div>
             <AdvancedFilters filters={advancedFilters} people={people} users={users} services={services} currentServiceYear={serviceYears.currentYear} lobs={lobs} towers={towers} hidden={!advancedFiltersOpen} onChange={(name, value) => setAdvancedFilters((current) => ({ ...current, [name]: value }))} />
            {view !== 'table' && oppState === 'loading' && <div className="board-state"><p>Cargando oportunidades…</p></div>}
            {view !== 'table' && oppState === 'error' && <div className="board-state"><p>No se pudieron cargar las oportunidades.</p><button className="button button-secondary" onClick={reloadOpportunities}>Reintentar</button></div>}
            {view === 'kanban'
              ? <Kanban cards={advancedFilteredPipelineCards} allCards={pipelineCards} expandedColumns={expandedColumns} onToggleColumn={(stageId) => setExpandedColumns((current) => toggleColumnExpanded(current, stageId))} onEdit={(record) => record.entityType === 'initiative' ? setEditingInitiative(record.sourceRecord) : setEditing(record)} onMove={moveBoardCard} onArchive={archiveRecord} onDelete={deleteRecord} />
              : view === 'table'
                ? <OpportunityManagementPanel opportunities={showingArchivedOpportunities ? filteredArchivedOpportunities : filteredPipelineOpportunities} onEdit={setEditing} loading={archivedView ? archivedLoading : oppState === 'loading'} error={archivedView ? false : oppState === 'error'} onRetry={archivedView ? loadArchivedOpportunities : reloadOpportunities} archivedView={archivedView} onRestore={restoreArchivedOpportunity} onArchive={archiveRecord} onDelete={deleteRecord} />
                : <OpportunityRows opportunities={filteredPipelineOpportunities} onEdit={setEditing} />}
          </> : page === 'calendar'
             ? <CalendarPage initiatives={initiatives} opportunities={opportunities} agreements={agreements} onOpenEvent={openCalendarEvent} onNotice={showNotice} onMilestoneChange={() => setActionsVersion((value) => value + 1)} actionsVersion={actionsVersion} />
           : page === 'talents'
              ? <PeoplePage towers={towers} lobs={lobs} clients={clients} isAdministrator={user?.profile?.id === ADMIN_PROFILE_ID} onNotice={showNotice} certificationTarget={pendingCertificationTarget} onCertificationTargetHandled={() => setPendingCertificationTarget(null)} trainingNavigation={trainingNavigation} peopleNavigation={peopleNavigation} onTabChange={(tab) => navigate('talents', { tab })} onTrainingTabChange={(tab) => navigate('talents', { tab: 'training', subtab: tab })} onOpenCertifications={openCertifications} onOpenTrainingSection={openTrainingSection} onUnauthorized={() => setSession({ status: 'anonymous', user: null })} />
           : page === 'projects'
                ? <ProjectsPage title={title} subtitle={subtitle} clients={clients} towers={towers} services={services} opportunities={opportunities} currentServiceYear={serviceYears.currentYear} users={users} currentUserId={user.id} projectNavigation={projectNavigation} onTabChange={(tab) => navigate('projects', { tab })} onNotice={showNotice} onMilestoneMutation={() => setActionsVersion((value) => value + 1)} onUnauthorized={() => setSession({ status: 'anonymous', user: null })} />
          : page === 'analytics'
             ? <ReportErrorBoundary message="No se pudieron mostrar los informes. El resto de la aplicación sigue disponible." resetLabel="Reintentar" onReset={() => {}}><ReportsPage opportunities={opportunities} initiatives={initiatives} agreements={agreements} towers={towers} clients={clients} services={services} currentYear={serviceYears.currentYear} analyticsNavigation={analyticsNavigation} onTabChange={(tab) => navigate('analytics', { tab })} onNavigate={navigate} onUnauthorized={() => setSession({ status: 'anonymous', user: null })} /></ReportErrorBoundary>
          : (page === 'initiatives' || page === 'crossSelling')
               ? <InitiativeBoard page={page} title={title} subtitle={subtitle} onCreate={can('initiatives', 'edit') ? () => setEditingInitiative(page === 'crossSelling' ? { category: 'Cross-selling' } : {}) : null} initiatives={initiatives} archivedInitiatives={archivedInitiatives} archivedView={initiativesArchivedView} archivedLoading={initiativesArchivedLoading} onToggleArchived={toggleInitiativesArchivedView} onRestore={restoreArchivedInitiative} query={query} onQueryChange={setQuery} initiativeNavigation={initiativeNavigation} expandedColumns={expandedColumns} onToggleColumn={(stageId) => setExpandedColumns((current) => toggleColumnExpanded(current, stageId))} onEdit={setEditingInitiative} onMove={moveBoardCard} onArchive={archiveRecord} onDelete={deleteRecord} />
            : page === 'masterData'
              ? <MasterDataPage tab={masterTab} onSelectTab={(tab) => navigate('masterData', { tab })}>{renderSecondaryPage(masterTab)}</MasterDataPage>
             : page === 'resources'
                ? resourcePreview
                  ? <UploadedHtmlPreviewPage document={resourcePreview} onBack={() => setResourcePreview(null)} />
                   : <ResourcesPage onNavigate={navigate} onPreview={setResourcePreview} user={user} onCatalogChange={setResourceCatalog} />
            : resourcePage
              ? <ResourcePage key={resourcePage.id} title={resourcePage.label} src={resourcePage.previewSrc || resourcePage.resource} sandbox={Boolean(resourcePage.previewSrc)} onBack={backToResources} />
            : page === 'users'
              ? <UsersAdminPage currentUser={user} onActiveTabChange={setUsersAdminTab} onNavigateToTalent={(talentId) => navigate('talents', { tab: 'talentList', peopleFilter: { tab: 'talentList', filter: { talentId } } })} />
            : renderSecondaryPage(page)}
          </ModuleScope>
          <footer className="main-footer"><span>{APP_NAME} <b>·</b> Herramienta complementaria al CRM corporativo</span><span>Los importes reflejan oportunidades estimadas, no ingresos contratados.</span></footer>
        </div>
      </main>
      {editing !== null && <OpportunityDialog onNextActionDateSynced={syncNextActionDate(setOpportunities)} onHistoryChange={() => { setHistoryRefresh((value) => value + 1); setActionsVersion((value) => value + 1); }} record={editing} milestones={recordMilestones} onMilestonesChange={setRecordMilestones} users={users} clients={clients} towers={towers} services={services} currentServiceYear={serviceYears.currentYear} lobs={lobs} people={people} initiatives={initiatives} onQuickCreate={(kind, onCreated) => setMasterEditing({ kind, onCreated })} onClose={() => { setEditing(null); setRecordMilestones(null); setSaveError(''); setCommentsFocus(''); }} onSave={saveOpportunity} saving={saving} saveError={saveError} historyRefresh={historyRefresh} currentUserId={user.id} focusComments={Boolean(editing.id) && commentsFocus === `opportunity:${editing.id}`} />}
      {editingInitiative !== null && <InitiativeDialog onNextActionDateSynced={syncNextActionDate(setInitiatives)} record={editingInitiative} users={users} clients={clients} services={services} lobs={lobs} towers={towers} currentServiceYear={serviceYears.currentYear} onQuickCreate={(kind, onCreated) => setMasterEditing({ kind, onCreated })} onClose={() => { setEditingInitiative(null); setCommentsFocus(''); }} onSave={saveInitiative} onCreateOpportunity={startOpportunityFromInitiative} onUnlinkOpportunity={unlinkOpportunityFromInitiative} currentUserId={user.id} focusComments={Boolean(editingInitiative.id) && commentsFocus === `initiative:${editingInitiative.id}`} />}
      {editingAgreement !== null && <AgreementDialog onNextActionDateSynced={syncNextActionDate(setAgreements)} onHistoryChange={() => setHistoryRefresh((value) => value + 1)} historyRefresh={historyRefresh} agreement={editingAgreement} users={users} clients={clients} people={people} onQuickCreate={(kind, onCreated) => setMasterEditing({ kind, onCreated })} onClose={() => { setEditingAgreement(null); setCommentsFocus(''); }} onSave={saveAgreement} currentUserId={user.id} focusComments={Boolean(editingAgreement.id) && commentsFocus === `agreement:${editingAgreement.id}`} />}
      {creatingServiceYear && <ServiceYearDialog years={serviceYears.years} currentYear={serviceYears.currentYear} onClose={() => setCreatingServiceYear(false)} onSave={saveServiceYear} />}
      {masterEditing !== null && <MasterDialog kind={masterEditing.kind} record={masterEditing} people={people} lobs={lobs} onClose={() => setMasterEditing(null)} onSave={saveMaster} onSaved={(record) => masterEditing.onCreated?.(record.id)} />}
      {changingPassword && <PasswordChangeDialog onClose={() => setChangingPassword(false)} onChanged={() => { setChangingPassword(false); showNotice('Contraseña actualizada correctamente. Se han cerrado tus otras sesiones.'); }} />}
    </div>
    </PermissionsProvider>
  );
}

/** Shown when a page is opened (link, history or notification) without the module's "Ver" permission. */
function UnauthorizedPage({ onHome }) {
  return <section className="unauthorized-page" role="alert">
    <div className="kpi-icon orange"><Icon name="lock" /></div>
    <div>
      <h2>Acceso no autorizado</h2>
      <p>Tu perfil no tiene permiso para consultar esta sección. Si lo necesitas, solicítalo a un administrador.</p>
      <button type="button" className="button button-secondary" onClick={onHome}>Ir a Inicio</button>
    </div>
  </section>;
}

/** "Asignado a": a system user account, separate from the people-master "Responsable". */
function AssigneeField({ value, users, onChange, disabled = false }) {
  return <label className="form-field">Asignado a<select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}><option value="">Sin asignar</option>{users.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><span className="field-hint">Usuario del sistema. Recibirá una notificación.</span></label>;
}

function AssigneeBadge({ name }) {
  if (!name) return null;
  return <span className="card-assignee" title={`Asignado a ${name}`}><Avatar name={name} compact /><span className="sr-only">Asignado a {name}</span></span>;
}

/** Top-bar bell with an unread badge and a popover listing the latest notifications. */
function NotificationBell({ notifications, unreadCount, onOpen, onMarkAllRead }) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelId = useId();
  const badge = unreadBadgeLabel(unreadCount);
  useEffect(() => {
    if (!open) return undefined;
    panelRef.current?.focus();
    const handlePointerDown = (event) => {
      if (!containerRef.current?.contains(event.target)) setOpen(false);
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);
  const now = new Date();
  return <div className="notification-menu" ref={containerRef}>
    <button type="button" ref={triggerRef} className="icon-button notification-button" aria-label={badge ? `Notificaciones: ${unreadCount} sin leer` : 'Notificaciones'} aria-haspopup="true" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((value) => !value)}><Icon name="bell" size={19} />{badge && <span className="notification-badge" aria-hidden="true">{badge}</span>}</button>
    {open && <section className="notification-panel" id={panelId} ref={panelRef} tabIndex={-1} aria-label="Notificaciones">
      <div className="notification-panel-heading"><h2>Notificaciones</h2><button type="button" className="inline-link" onClick={onMarkAllRead} disabled={unreadCount === 0}>Marcar todas como leídas</button></div>
      {notifications.length === 0
        ? <p className="notification-empty">No tienes notificaciones.</p>
        : <ul className="notification-list">{notifications.map((item) => <li key={item.id}><button type="button" className={`notification-item${item.readAt ? '' : ' unread'}`} onClick={() => { setOpen(false); onOpen(item); }}>{!item.readAt && <span className="notification-unread-dot" aria-hidden="true" />}<span className="notification-text"><span>{item.message}</span><small><time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString('es-ES')}>{formatNotificationTime(item.createdAt, now)}</time>{!item.readAt && <span className="sr-only"> · sin leer</span>}</small></span></button></li>)}</ul>}
    </section>}
  </div>;
}

/**
 * KPI card. With `onClick` the card body is a button (navigation or, with `expanded`, a
 * disclosure whose panel is passed as `children` and rendered inside the same card).
 * Long labels, values and details wrap or truncate; the full text stays in the tooltip.
 */
function Kpi({ icon, color, label, value, detail, onClick, actionLabel, children, className = '' }) {
  const body = <>
    <span className={`kpi-icon ${color}`}><Icon name={icon} size={18} /></span>
    <span className="kpi-content">
      <span className="kpi-label" title={label}>{label}</span>
      <span className="kpi-value-row"><strong title={value}>{value}</strong></span>
      <small title={detail}>{detail}</small>
    </span>
  </>;
  return <article className={`kpi-card${onClick ? ' kpi-card-interactive' : ''}${className ? ` ${className}` : ''}`}>
    {onClick
      ? <button type="button" className="kpi-card-main" onClick={onClick} aria-label={`${label}: ${value}. ${actionLabel || ''}`.trim()} title={actionLabel}>{body}</button>
      : <div className="kpi-card-main">{body}</div>}
    {children}
  </article>;
}

/** Shared KPI filters, backed by App state so Inicio and Oportunidades stay synchronized. */
function KpiControls({ kpiYear, kpiYears, deliveryType, onYearChange, onDeliveryTypeChange }) {
  return <div className="kpi-toolbar">
    <label className="filter-select kpi-year-select"><Icon name="calendar" size={15} /><span>Año</span><select value={String(kpiYear)} onChange={(event) => onYearChange(event.target.value === ALL_YEARS ? ALL_YEARS : Number(event.target.value))} aria-label="Año de creación de los indicadores">{kpiYears.map((year) => <option key={year} value={String(year)}>{year}</option>)}<option value={ALL_YEARS}>Todos</option></select></label>
    <label className="filter-select kpi-delivery-select"><span>Tipo de delivery</span><select value={deliveryType} onChange={(event) => onDeliveryTypeChange(event.target.value)} aria-label="Filtrar indicadores por tipo de delivery"><option value="all">Todos</option>{DELIVERY_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
    <span className="kpi-toolbar-hint">{kpiYear === ALL_YEARS ? 'Todos los registros' : `Registros creados en ${kpiYear}`}</span>
  </div>;
}

/** Pipeline QE and its probability-weighted value in one card split by a thin divider. */
/**
 * "Desglose por tipo" of the active opportunities card. It floats over the page instead of growing
 * the card, so every KPI card keeps the row height and no label is clipped. Closes on an outside
 * click or Escape (focus returns to the toggle).
 */
function KpiBreakdown({ open, items, onToggle, onSelect }) {
  const containerRef = useRef(null);
  const toggleRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) onToggle();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') { onToggle(); toggleRef.current?.focus(); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onToggle]);
  return <div className="kpi-breakdown-control" ref={containerRef}>
    <button ref={toggleRef} type="button" className="button button-secondary" aria-expanded={open} aria-controls="kpi-opportunity-breakdown" onClick={onToggle}>{open ? 'Ocultar desglose' : 'Desglose por tipo'}<Icon name="chevron" size={14} /></button>
    <ul className="kpi-breakdown" id="kpi-opportunity-breakdown" aria-label="Oportunidades por tipo" hidden={!open}>{items.map((item) => <li key={item.id}><button type="button" className="kpi-breakdown-item" onClick={() => onSelect?.(item)} aria-label={`Ver ${item.count} oportunidades: ${item.label}`}><span className={`status-pill opportunity-type-pill ${item.tone}${item.id === 'none' ? ' missing' : ''}`}>{item.label}</span><strong>{item.count}</strong></button></li>)}</ul>
  </div>;
}

function PipelineKpiCards({ kpis, kpiYear, kpiDeliveryType = 'all', onNavigate, opportunityBreakdownOpen, onToggleOpportunityBreakdown }) {
  return <section className="kpi-grid" aria-label="Indicadores principales">
    <Kpi icon="users" color="blue" label="Clientes" value={String(kpis.activeClients)} detail={kpiYear === ALL_YEARS ? 'Cuentas únicas con actividad' : `Cuentas únicas en registros de ${kpiYear}`} onClick={() => navigateFromKpi(onNavigate, 'clients')} actionLabel="Ver clientes" />
    <Kpi icon="share" color="teal" label="Iniciativas activas" value={String(kpis.activeInitiatives)} detail="Sin completadas ni archivadas" onClick={() => navigateFromKpi(onNavigate, 'initiatives')} actionLabel="Ver iniciativas" />
    <Kpi icon="target" color="violet" label="Oportunidades activas" value={String(kpis.activeOpportunities)} detail="Sin resultado registrado" onClick={() => navigateFromKpi(onNavigate, 'opportunities')} actionLabel="Ver oportunidades" className="kpi-card-popover-host">
      <KpiBreakdown open={opportunityBreakdownOpen} items={kpis.opportunityTypes} onToggle={onToggleOpportunityBreakdown} onSelect={(item) => navigateFromOpportunityBreakdown(onNavigate, item.id, kpiYear, kpiDeliveryType)} />
    </Kpi>
    <Kpi icon="layers" color="blue" label="Acuerdos Marco" value={String(kpis.activeAgreements)} detail="Registros activos" onClick={() => navigateFromKpi(onNavigate, 'agreements')} actionLabel="Ver acuerdos marco" />
    <PipelineQeKpi pipelineQe={kpis.pipelineQe} weightedPipeline={kpis.weightedPipeline} openCount={kpis.activeOpportunities} onNavigate={onNavigate} />
    <Kpi icon="check" color="green" label="Importe ganado €" value={formatCurrency(kpis.won.amount)} detail={`${kpis.won.count} Ganadas`} onClick={() => navigateFromKpi(onNavigate, 'won')} actionLabel="Ver oportunidades ganadas" />
    <Kpi icon="briefcase" color="teal" label="Proyectos" value={String(kpis.projects)} detail="Proyectos de entrega sin cerrar" onClick={() => navigateFromKpi(onNavigate, 'projects')} actionLabel="Ver proyectos" />
  </section>;
}

/** Upcoming due items and explainable alerts from permission-scoped feeds. */
function UpcomingActionsPanel({ initiatives, opportunities, agreements, deliveryProjects, clients, people, actionsVersion = 0, onOpenEvent, onNavigate, onOpenTrainingSection }) {
  const { can } = usePermissions();
  const [feeds, setFeeds] = useState({ actions: [], milestones: [], assignments: [], certifications: [], trainingPlans: [] });
  useEffect(() => {
    let cancelled = false;
    const empty = Promise.resolve({ records: [], milestones: [], actions: [] });
    const safe = (promise) => promise.catch(() => ({}));
    Promise.all([
      safe(listScheduledActions()),
      safe(can('opportunities') ? listAllMilestones() : empty),
      safe(can('projects') ? listAllMilestones('delivery-projects') : empty),
      safe(can('people') ? listOperationRecords('assignments') : empty),
      safe(can('training') ? listOperationRecords('talent-certifications') : empty),
      safe(can('training') ? listOperationRecords('training-plan') : empty),
    ]).then(([actionResult, opportunityMilestones, projectMilestones, assignments, certifications, trainingPlans]) => {
      if (cancelled) return;
      setFeeds({
        actions: actionResult?.actions || [],
        milestones: [...(opportunityMilestones?.milestones || []), ...(projectMilestones?.milestones || [])],
        assignments: assignments?.records || [], certifications: certifications?.records || [], trainingPlans: trainingPlans?.records || [],
      });
    });
    return () => { cancelled = true; };
  }, [actionsVersion, can, initiatives, opportunities, agreements, deliveryProjects]);
  const allowedModules = ['opportunities', 'initiatives', 'agreements', 'projects', 'people'].filter((module) => can(module));
  if (can('training')) allowedModules.push('training');
  const dueItems = useMemo(() => buildUpcomingActions({ initiatives, opportunities, agreements, deliveryProjects, ...feeds, clients, people }, new Date()), [initiatives, opportunities, agreements, deliveryProjects, feeds, clients, people]);
  const alerts = useMemo(() => deriveHomeAlerts({ allowedModules, initiatives, opportunities, agreements, deliveryProjects, assignments: feeds.assignments, actions: feeds.actions, milestones: feeds.milestones }, new Date()), [allowedModules.join(','), initiatives, opportunities, agreements, deliveryProjects, feeds.assignments, feeds.actions, feeds.milestones]);
  return <div className="home-due-grid">
    <section className="panel-card upcoming-actions" aria-labelledby="upcoming-actions-title">
      <div className="panel-heading"><div><h3 id="upcoming-actions-title">Próximos vencimientos</h3><p>Desde hoy y durante {UPCOMING_ACTIONS_HORIZON_DAYS} días · <strong>{actionCountLabel(dueItems.total)}</strong></p></div><button type="button" className="inline-link" onClick={() => onNavigate('calendar')}>Ver calendario</button></div>
      {dueItems.items.length === 0 ? <p className="empty-state">No hay vencimientos en los próximos {UPCOMING_ACTIONS_HORIZON_DAYS} días.</p> : <ul className="upcoming-actions-list">{dueItems.items.map((item) => <li key={item.key}>
        <button type="button" className="upcoming-action-row" onClick={() => item.event.type === 'training_plan' ? onOpenTrainingSection?.('trainingPlan', { recordIds: [item.event.recordId] }) : onOpenEvent?.(item.event)} aria-label={`${formatActionDate(item.date)}. ${item.recordTypeLabel} ${item.recordName}${item.actionText ? `: ${item.actionText}` : ''}. Abrir registro`}>
          <span className="upcoming-action-when"><span className="upcoming-action-date"><Icon name="calendar" size={14} />{formatActionDate(item.date)}</span><span className={`expiry-chip expiry-chip-${item.countdown.tone}`}>{item.countdown.label}</span></span>
          <span className="upcoming-action-main"><span className="upcoming-action-title"><span className={`status-pill ${item.recordTypeTone}`}>{item.recordTypeLabel}</span><strong title={item.recordName}>{item.recordName}</strong></span>{item.actionText && <span className="upcoming-action-text" title={item.actionText}>{item.actionText}</span>}{(item.client || item.responsible) && <small>{[item.client, item.responsible].filter(Boolean).join(' · ')}</small>}</span>
          <Icon name="chevron" size={16} />
        </button>
      </li>)}</ul>}
    </section>
    <HomeAlertsPanel alerts={alerts} onOpenEvent={onOpenEvent} />
  </div>;
}

function HomeAlertsPanel({ alerts, onOpenEvent }) {
  return <section className="panel-card home-alerts" aria-labelledby="home-alerts-title">
    <div className="panel-heading"><div><h3 id="home-alerts-title">Alertas</h3><p>{alerts.length ? `${alerts.length} incidencias que requieren revisión` : 'Sin incidencias detectadas'}</p></div></div>
    {alerts.length === 0 ? <p className="empty-state">No hay alertas para los datos visibles.</p> : <ul className="home-alert-list">{alerts.map((alert) => <li key={alert.id}>{alert.event ? <button type="button" onClick={() => onOpenEvent?.(alert.event)}><strong>{alert.title}</strong><span>{alert.description}</span><small>Abrir registro <Icon name="arrow" size={13} /></small></button> : <div><strong>{alert.title}</strong><span>{alert.description}</span></div>}</li>)}</ul>}
  </section>;
}

function PipelineQeKpi({ pipelineQe, weightedPipeline, openCount, onNavigate }) {
  const pipelineValue = formatCurrency(pipelineQe);
  const hasWeighted = weightedPipeline !== null && weightedPipeline !== undefined;
  const weightedValue = hasWeighted ? formatCurrency(weightedPipeline) : '—';
  const weightedDetail = hasWeighted ? 'Importe QE × probabilidad' : 'Sin probabilidad registrada';
  // Two independent cards so the KPI grid is a balanced 4 × 2 with equal card sizes.
  return <>
    <Kpi icon="chart" color="green" label="Pipeline abierto" value={pipelineValue} detail={`${openCount} Abiertas · Importe × participación QA`} onClick={() => navigateFromKpi(onNavigate, 'pipeline')} actionLabel="Ver oportunidades abiertas" />
    <Kpi icon="chart" color="orange" label="Pipeline ponderado" value={weightedValue} detail={weightedDetail} onClick={() => navigateFromKpi(onNavigate, 'pipeline')} actionLabel="Ver oportunidades abiertas" />
  </>;
}

const VIEW_SWITCH_OPTIONS = [['kanban', 'Kanban'], ['table', 'Tabla'], ['list', 'Lista']];

/** Kanban / Lista / Tabla selector shared by CRM QE and Iniciativas. */
function ViewSwitch({ value, onChange }) {
  return <div className="view-switch" role="group" aria-label="Tipo de vista">{VIEW_SWITCH_OPTIONS.map(([id, label]) => <button type="button" key={id} aria-pressed={value === id} className={value === id ? 'active' : ''} onClick={() => onChange(id)}>{label}</button>)}</div>;
}

function AdvancedFilters({ filters, people, users = [], services = [], currentServiceYear, lobs = [], towers = [], hidden, onChange }) {
  const field = (name, label, type = 'text', options = null) => (
    <label className="advanced-filter-field" key={name}>
      <span>{label}</span>
      {options
        ? <select value={filters[name]} onChange={(event) => onChange(name, event.target.value)}>{options.map(([value, optionLabel]) => <option key={value} value={value}>{optionLabel}</option>)}</select>
        : <input type={type} value={filters[name]} onChange={(event) => onChange(name, event.target.value)} min={type === 'number' ? 0 : undefined} step={type === 'number' ? 'any' : undefined} />}
    </label>
  );
  return <section className="advanced-filters-panel" id="advanced-filters-panel" aria-label="Filtros avanzados del pipeline" hidden={hidden}>
    {field('account', 'Cliente / cuenta')}
    {field('opportunityType', 'Tipo', 'text', [['all', 'Todos'], ...opportunityTypes.map((item) => [item.id, item.label]), [MISSING_OPPORTUNITY_TYPE_FILTER, 'Sin tipo']])}
    {field('serviceId', 'Servicio', 'text', [['all', 'Todos'], ...services.map((item) => [item.id, `${serviceLabel(item, currentServiceYear)}${item.active === false ? ' (inactivo)' : ''}`])])}
    {field('lobId', 'LoB', 'text', [['all', 'Todas'], ...lobs.map((item) => [item.id, item.name])])}
    {field('towerId', 'Tower', 'text', [['all', 'Todas'], ...towers.map((item) => [item.id, item.name])])}
    {field('bidManagerId', 'Responsable de propuestas', 'text', [['all', 'Todos'], ...people.map((person) => [person.id, person.name])])}
    {field('assignedUserId', 'Asignado a', 'text', [['all', 'Todos'], [ASSIGNED_TO_ME_FILTER, 'Asignadas a mí'], [UNASSIGNED_FILTER, 'Sin asignar'], ...users.map((item) => [item.id, item.name])])}
    {field('minAmount', 'Importe mínimo', 'number')}
    {field('maxAmount', 'Importe máximo', 'number')}
    {field('minQaPercent', 'QA mínimo (%)', 'number')}
    {field('maxQaPercent', 'QA máximo (%)', 'number')}
    {field('externalNumber', 'N.º externo')}
    {field('registryId', 'ICRM')}
    {field('due', 'Próximo hito')}
    {field('tags', 'Etiquetas')}
    {field('closureReason', 'Motivo de cierre')}
    {field('createdFrom', 'Creado desde', 'date')}
    {field('createdTo', 'Creado hasta', 'date')}
    {field('updatedFrom', 'Actualizado desde', 'date')}
    {field('updatedTo', 'Actualizado hasta', 'date')}
    {field('outcome', 'Resultado', 'text', [['all', 'Todos'], [OPEN_OUTCOME_FILTER, 'Sin resultado (abiertas)'], ...opportunityOutcomes.map((item) => [item.id, item.label])])}
    {field('resolutionFrom', 'Resolución desde', 'date')}
    {field('resolutionTo', 'Resolución hasta', 'date')}
    {field('marketScope', 'Ámbito', 'text', [['all', 'Todos'], ...opportunityMarketScopes.map((item) => [item.id, item.label]), [MISSING_OPTION_FILTER, 'Sin ámbito']])}
    {field('contractType', 'Tipo de contrato', 'text', [['all', 'Todos'], ...opportunityContractTypes.map((item) => [item.id, item.label]), [MISSING_OPTION_FILTER, 'Sin tipo de contrato']])}
    {field('serviceType', 'Tipo de servicio', 'text', [['all', 'Todos'], ...opportunityServiceTypes.map((item) => [item.id, item.label]), [MISSING_OPTION_FILTER, 'Sin tipo de servicio']])}
    {field('reusable', 'Reutilizable', 'text', [['all', 'Todas'], [REUSABLE_FILTER, 'Sí'], [NOT_REUSABLE_FILTER, 'No']])}
  </section>;
}

function Kanban({ cards, allCards, stageList = stages, expandedColumns, onToggleColumn, onEdit, onMove, onArchive, onDelete }) {
  const access = useModuleAccess();
  const [draggingId, setDraggingId] = useState(null);
  const [dragOverStage, setDragOverStage] = useState(null);
  const suppressClickRef = useRef(false);
  const handleCardClick = (record) => {
    if (suppressClickRef.current) { suppressClickRef.current = false; return; }
    onEdit(record);
  };
  const handleDragStart = (event, record) => {
    suppressClickRef.current = true;
    setDraggingId(record.cardKey || record.id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', record.cardKey || record.id);
  };
  const handleDragEnd = () => {
    setDraggingId(null);
    setDragOverStage(null);
    window.requestAnimationFrame(() => { suppressClickRef.current = false; });
  };
  const handleDragOver = (event, stageId) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDragOverStage(stageId);
  };
  const handleDragLeave = (event, stageId) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setDragOverStage((current) => current === stageId ? null : current);
  };
  const handleDrop = (event, stageId) => {
    event.preventDefault();
    if (!access.canEdit) return;
    const key = event.dataTransfer.getData('text/plain') || draggingId;
    setDraggingId(null);
    setDragOverStage(null);
    const record = allCards.find((item) => (item.cardKey || item.id) === key);
    if (record) onMove(record, stageId);
  };
  return <div className="kanban-board" aria-label="Cartera comercial por etapa">
    <p className="sr-only">Arrastra las tarjetas entre columnas o abre una tarjeta y cambia la etapa.</p>
    {stageList.map((stage) => {
      const stageCards = cards.filter((item) => item.stage === stage.id);
      const totalCount = allCards.filter((item) => item.stage === stage.id).length;
      const isExpanded = Boolean(expandedColumns[stage.id]);
      const { visibleCards, hiddenCount, canToggle } = getColumnVisibility(stageCards, isExpanded);
      return <section className={`kanban-column ${stage.id}${dragOverStage === stage.id ? ' drag-over' : ''}`} key={stage.id} aria-label={`${stage.label}: ${totalCount} registros totales`} onDragEnter={(event) => handleDragOver(event, stage.id)} onDragOver={(event) => handleDragOver(event, stage.id)} onDragLeave={(event) => handleDragLeave(event, stage.id)} onDrop={(event) => handleDrop(event, stage.id)}>
        <div className={`column-heading ${stage.tone}`}><span className="stage-indicator" /><h3>{stage.label}</h3><span className="column-count">{totalCount}</span><button className="column-menu" aria-label={`Opciones de ${stage.label}`}><Icon name="dots" size={17} /></button></div>
        <div className="column-cards">{visibleCards.map((record) => <OpportunityCard key={record.cardKey || record.id} record={record} stageList={stageList} onCardClick={handleCardClick} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onArchive={onArchive} onDelete={onDelete} isDragging={draggingId === (record.cardKey || record.id)} />)}{stageCards.length === 0 && <div className="empty-column">No hay registros para estos filtros.</div>}</div>
        {(canToggle || (isExpanded && totalCount > COLLAPSED_CARD_LIMIT)) && <button className="show-more" aria-expanded={isExpanded} onClick={() => onToggleColumn(stage.id)}>{isExpanded ? '− Ver menos' : `+ Ver más (${hiddenCount})`}</button>}
      </section>;
    })}
  </div>;
}

function OpportunityCard({ record, onCardClick, onDragStart, onDragEnd, onArchive, onDelete, isDragging }) {
  const access = useModuleAccess();
  const stage = stages.find((item) => item.id === record.stage);
  const isInitiative = record.entityType === 'initiative';
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef(null);
  const triggerRef = useRef(null);
  const actionRef = useRef(null);
  useEffect(() => {
    if (!menuOpen) return undefined;
    actionRef.current?.focus();
    const handlePointerDown = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const handleFocusIn = (event) => {
      if (!menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenuOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);
  const runMenuAction = async (action) => {
    setBusy(true);
    const done = await action(record);
    setBusy(false);
    if (done) setMenuOpen(false);
  };
  const handleDragStart = (event) => {
    if (event.target.closest?.('[data-card-menu]')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onDragStart(event, record);
  };
  // Initiatives are tinted by their next action date; the text cue keeps color from being the only signal.
  const urgency = isInitiative ? describeInitiativeUrgency(record) : { level: 'none', label: '' };
  return <article className={`opportunity-card${isInitiative ? ' initiative-card' : ''}${urgency.level !== 'none' ? ` urgency-${urgency.level}` : ''}${isDragging ? ' dragging' : ''}`} draggable={access.canEdit} onDragStart={handleDragStart} onDragEnd={onDragEnd}>
    <button type="button" className="card-body-button" onClick={() => onCardClick(record)} title="Arrastra para cambiar de etapa" aria-label={`Editar ${isInitiative ? 'iniciativa' : 'oportunidad'} ${record.title}, ${record.account || NO_CLIENT_LABEL}${urgency.label ? `. ${urgency.label}` : ''}`}>
      <div className="card-top"><span className="opportunity-id">{record.id}</span>{isInitiative ? <span className="initiative-type-pill">Iniciativa · {record.categoryLabel}</span> : <><OpportunityTypePill type={record.opportunityType} />{record.number && <span className="external-opportunity-number">N.º {record.number}</span>}</>}<span className={`card-stage-dot ${stage?.tone || ''}`} title={stage?.label || record.stage} /></div>
      <h4>{record.title}</h4><div className="card-client"><span className="client-glyph">{(record.account || '—').charAt(0)}</span><span>{record.account || NO_CLIENT_LABEL}</span></div>
      {urgency.label && <span className={`urgency-cue ${urgency.level}`}>{urgency.label}</span>}
      <div className="card-value-row">{isInitiative ? <><strong className={`priority-text ${String(record.priority || 'media').toLowerCase()}`}>{record.priority || 'Media'}</strong><span className="tower-pill">{record.statusLabel}</span></> : <><strong>{record.amount}</strong><span className="tower-pill">{record.tower}</span></>}</div>
      {!isInitiative && record.weightedAmount !== null && record.weightedAmount !== undefined && <small className="weighted-amount">Ponderado: {formatCurrency(Number(record.weightedAmount))}</small>}
      {!isInitiative && record.nextActionDate && <small className="card-next-action" title="Fecha de próxima acción"><Icon name="clock" size={12} /><span className="sr-only">Próxima acción: </span><NextActionDate record={record} recordType="opportunity" /></small>}
      <div className="card-bottom"><span className="card-date"><Icon name={isInitiative ? 'calendar' : (record.due || '').includes('Ganada') ? 'check' : 'calendar'} size={13} />{isInitiative ? (record.nextActionDate || 'Sin próxima acción') : (record.due || 'Por definir')}</span>{!isInitiative && record.outcome && <span className={`status-pill ${opportunityOutcomes.find((item) => item.id === record.outcome)?.tone || 'gray'}`}>{opportunityOutcomes.find((item) => item.id === record.outcome)?.label || record.outcome}</span>}{!isInitiative && record.pep && <span className="pep-pill" title={record.pep}>PEP</span>}<AssigneeBadge name={record.assignedUserName} />{!isInitiative && <span className="card-owner"><Avatar name={record.owner} compact /></span>}</div>
    </button>
    {(access.canEdit || access.canDelete) && <div className="card-menu-container" ref={menuRef} data-card-menu>
      <button type="button" className="card-menu-button" ref={triggerRef} draggable={false} aria-label={`Opciones de ${isInitiative ? 'iniciativa' : 'oportunidad'} ${record.title}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}><Icon name="dots" size={16} /></button>
      {menuOpen && <div className="card-menu-popup" role="menu">{access.canEdit && <button type="button" role="menuitem" ref={actionRef} disabled={busy} onClick={() => runMenuAction(onArchive)}>Archivar</button>}{access.canDelete && <button type="button" role="menuitem" ref={access.canEdit ? undefined : actionRef} className="danger" disabled={busy} onClick={() => runMenuAction(onDelete)}>Eliminar</button>}</div>}
    </div>}
  </article>;
}

function OutcomeCell({ outcome }) {
  const described = describeOpportunityOutcome(outcome);
  return described ? <span className={`status-pill ${described.tone}`}>{described.label}</span> : '—';
}

function OpportunityTypePill({ type }) {
  const { label, tone, missing } = describeOpportunityType(type);
  return <span className={`status-pill opportunity-type-pill ${tone}${missing ? ' missing' : ''}`}>{label}</span>;
}

// Sort keys shared by the opportunity tables: stage follows the pipeline order and
// records without outcome or type sort last (as empty values).
const stageOrder = (item) => {
  const index = stages.findIndex((stage) => stage.id === item.stage);
  return index === -1 ? null : index;
};
// Priority sorts Alta -> Media -> Baja (unknown values fall back to their text).
const priorityOrder = (priority) => {
  const index = initiativePriorities.indexOf(priority);
  return index === -1 ? priority : index;
};
const outcomeSortLabel =(item) => describeOpportunityOutcome(item.outcome)?.label || '';
const typeSortLabel = (item) => {
  const described = describeOpportunityType(item.opportunityType);
  return described.missing ? '' : described.label;
};

function OpportunityRows({ opportunities, onEdit }) {
  return <div className="list-view">{opportunities.map((item) => <button className="list-row" key={item.id} onClick={() => onEdit(item)}><span className="list-accent" /><span className="list-main"><small>{item.id}{item.number && ` · N.º ${item.number}`} <span>·</span> {opportunityClientLabel(item)}</small><strong>{item.title}</strong></span><CompactStageProgress stages={stages} selectedStage={item.stage} /><span className="list-tower">{item.tower}</span><strong className="list-amount">{item.amount}</strong><span className="table-owner"><Avatar name={item.owner} compact />{item.owner}</span><span className="list-date"><Icon name="calendar" size={14} />{item.due}</span><Icon name="chevron" size={16} /></button>)}{opportunities.length === 0 && <p className="empty-state">No hay oportunidades que coincidan con los filtros.</p>}</div>;
}

/** "Datos Maestros": one page whose tabs hold the former Clientes, LoB, Towers, Responsables and Servicios pages. */
function MasterDataPage({ tab, onSelectTab, children }) {
  const tabRefs = useRef({});
  const baseId = useId();
  const focusTab = (index) => {
    const next = MASTER_DATA_TABS[(index + MASTER_DATA_TABS.length) % MASTER_DATA_TABS.length];
    onSelectTab(next.id);
    tabRefs.current[next.id]?.focus();
  };
  const handleKeyDown = (event) => {
    const index = MASTER_DATA_TABS.findIndex((item) => item.id === tab);
    if (event.key === 'ArrowRight') focusTab(index + 1);
    else if (event.key === 'ArrowLeft') focusTab(index - 1);
    else if (event.key === 'Home') focusTab(0);
    else if (event.key === 'End') focusTab(MASTER_DATA_TABS.length - 1);
    else return;
    event.preventDefault();
  };
  return <section className="master-data-page">
    <div className="master-data-tabs" role="tablist" aria-label="Datos maestros" onKeyDown={handleKeyDown}>
      {MASTER_DATA_TABS.map((item) => <button key={item.id} ref={(node) => { tabRefs.current[item.id] = node; }} type="button" role="tab" id={`${baseId}-tab-${item.id}`} aria-selected={item.id === tab} aria-controls={`${baseId}-panel`} tabIndex={item.id === tab ? 0 : -1} className={`master-data-tab${item.id === tab ? ' active' : ''}`} onClick={() => onSelectTab(item.id)}>{item.label}</button>)}
    </div>
    <div className="master-data-panel" role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${tab}`}>{children}</div>
  </section>;
}

/** "Recursos": static references plus the durable documents and links managed by Administrators. */
function ResourcesPage({ onNavigate, onPreview, user, onCatalogChange }) {
  const isAdministrator = user?.profile?.id === ADMIN_PROFILE_ID;
  const showNotice = useNotice();
  const dialogRef = useRef(null);
  const [resources, setResources] = useState({ documents: [], links: [], builtins: {} });
  const [modal, setModal] = useState(null);
  const [editingSections, setEditingSections] = useState({ documents: false, links: false });
  const [form, setForm] = useState({ title: '', url: '', file: null });
  const [replacementFile, setReplacementFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const loadResources = () => listResources().then((result) => {
    const catalog = { documents: result?.documents || [], links: result?.links || [], builtins: result?.builtins || {} };
    setResources(catalog);
    onCatalogChange?.({ builtins: catalog.builtins });
    setLoadError('');
  }).catch((error) => setLoadError(error?.message || 'No se pudieron cargar los recursos.'));
  useEffect(() => { void loadResources(); }, []);
  useEffect(() => {
    if (modal && !dialogRef.current?.open) dialogRef.current?.showModal();
    else if (!modal && dialogRef.current?.open) dialogRef.current.close();
  }, [modal]);

  const openAddDocument = () => { setForm({ title: '', url: '', file: null }); setModal({ mode: 'add-document' }); };
  const openAddLink = () => { setForm({ title: '', url: '', file: null }); setModal({ mode: 'add-link' }); };
  const beginResourceEdit = (item) => {
    const title = item.displayTitle || item.title || item.label || item.fileName;
    setForm({ title, url: item.url || item.href || '', file: null });
    setReplacementFile(null);
    setModal({ mode: 'edit', item });
  };
  const requestDelete = (item) => setModal({ mode: 'delete', item });
  const toggleResourceEditing = (kind) => {
    const section = kind === 'document' ? 'documents' : 'links';
    const isEditing = editingSections[section];
    setEditingSections((current) => ({ ...current, [section]: !current[section] }));
    if (isEditing && modal?.mode === 'edit' && modal.item.kind === kind) {
      setModal(null);
      setReplacementFile(null);
    }
  };
  const submitResourceForm = async (event) => {
    event.preventDefault();
    if (!modal || busy) return;
    const rawTitle = String(form.title ?? '');
    const displayTitle = rawTitle.normalize('NFC').trim();
    if (/[\u0000-\u001f\u007f]/.test(rawTitle) || !displayTitle || /^undefined$/i.test(displayTitle) || displayTitle.length > 200) {
      showNotice('Introduce un título válido para mostrar.', 'error');
      return;
    }
    setBusy(true);
    try {
      if (modal.mode === 'add-document') {
        await uploadResourceDocument(form.file, displayTitle);
        showNotice('Documento interno añadido.');
      } else if (modal.mode === 'add-link') {
        await createResourceLink({ title: displayTitle, url: form.url });
        showNotice('Enlace externo añadido.');
      } else {
        const { item } = modal;
        if (item.builtin) {
          if (item.kind === 'document' && replacementFile) await replaceBuiltinResourceDocument(item.id, replacementFile, displayTitle);
          else await updateBuiltinResource(item.id, item.kind === 'link' ? { title: displayTitle, url: form.url } : { title: displayTitle });
        } else if (item.kind === 'link') {
          await updateResourceLink(item.id, { title: displayTitle, url: form.url });
        } else if (replacementFile) {
          await replaceResourceDocument(item.id, replacementFile, displayTitle);
        } else {
          await updateResourceDocumentTitle(item.id, displayTitle);
        }
        showNotice(item.kind === 'link' ? 'Enlace externo actualizado.' : 'Documento interno actualizado.');
      }
      setModal(null);
      setReplacementFile(null);
      await loadResources();
    } catch (error) { showNotice(error?.message || 'No se pudo guardar el recurso.', 'error'); }
    finally { setBusy(false); }
  };
  const deleteResource = async () => {
    if (modal?.mode !== 'delete' || !modal.item || busy || !isAdministrator) return;
    setBusy(true);
    try {
      const { item } = modal;
      if (item.builtin) await deleteBuiltinResource(item.id);
      else if (item.kind === 'document') await deleteResourceDocument(item.id);
      else await deleteResourceLink(item.id);
      setModal(null);
      await loadResources();
      showNotice('Recurso eliminado.');
    } catch (error) { showNotice(error?.message || 'No se pudo eliminar el recurso.', 'error'); }
    finally { setBusy(false); }
  };

  const builtins = RESOURCE_SECTIONS.flatMap((section) => section.items).filter((item) => !resources.builtins[item.id]?.hidden).map((item) => {
    const override = resources.builtins[item.id] || {};
    return { ...item, title: override.title || item.label, href: item.href ? (override.url || item.href) : item.href, replaced: Boolean(override.replaced), builtin: true, kind: item.resource ? 'document' : 'link' };
  });
  const documents = [...builtins.filter((item) => item.kind === 'document'), ...resources.documents.map((item) => ({ ...item, title: item.displayTitle || item.fileName, kind: 'document', builtin: false }))];
  const externalLinks = [...builtins.filter((item) => item.kind === 'link'), ...resources.links.map((item) => ({ ...item, kind: 'link', builtin: false }))];
  const resourceName = (item) => item.title || item.displayTitle || item.fileName || item.label || 'Recurso';
  const adminActions = (item) => isAdministrator && editingSections[item.kind === 'document' ? 'documents' : 'links'] && <div className="resource-admin-actions"><button type="button" className="inline-link" onClick={() => beginResourceEdit(item)}>Editar</button><button type="button" className="inline-link comment-delete" onClick={() => requestDelete(item)}>Eliminar</button></div>;
  const isHtml = (item) => item.builtin ? Boolean(item.resource) : /\.html?$/i.test(item.fileName);
  return <div className="resource-sections">
    <section className="resource-list-card" aria-labelledby="resource-section-documents">
      <div className="resource-section-heading"><div><h2 className="resource-list-title" id="resource-section-documents">Documentos internos</h2><p className="resource-list-description">Documentación de referencia y archivos almacenados de forma privada.</p></div>{isAdministrator && <div className="resource-section-actions"><button type="button" className="button button-primary" onClick={openAddDocument}>Añadir documento</button><button type="button" className="button button-secondary" aria-pressed={editingSections.documents} aria-controls="resource-documents-list" onClick={() => toggleResourceEditing('document')}>{editingSections.documents ? 'Finalizar edición' : 'Editar'}</button></div>}</div>
      {loadError && <p className="form-error" role="alert">{loadError}</p>}
      <ul className="resource-list" id="resource-documents-list">
        {documents.map((item) => <li key={item.id} className="resource-managed-item"><div className="resource-row-main">
          {item.builtin || isHtml(item)
            ? <button type="button" className="resource-list-item" onClick={() => item.builtin ? onNavigate(item.id) : onPreview(item)}><span className="resource-list-icon"><Icon name={item.builtin ? 'book' : 'file'} size={17} /></span><span className="resource-list-copy"><span className="resource-list-label">{resourceName(item)}</span>{!item.builtin && <small className="resource-list-filename">{item.fileName}</small>}</span><Icon name="chevron" size={15} /></button>
            : <a className="resource-list-item" href={`/api/resources/files/${encodeURIComponent(item.id)}`} download><span className="resource-list-icon"><Icon name="file" size={17} /></span><span className="resource-list-copy"><span className="resource-list-label">{resourceName(item)}</span><small className="resource-list-filename">{item.fileName}</small></span><span className="resource-list-hint">Descargar</span></a>}
          {adminActions(item)}
        </div></li>)}
      </ul>
      <p className="resource-list-description resource-format-note">PDF, Office, RTF, CSV, texto y HTML (.html/.htm) · máximo 20 MB.</p>
    </section>
    <section className="resource-list-card" aria-labelledby="resource-section-external">
      <div className="resource-section-heading"><div><h2 className="resource-list-title" id="resource-section-external">Enlaces externos</h2><p className="resource-list-description">Espacios corporativos. Se abren en una pestaña nueva.</p></div>{isAdministrator && <div className="resource-section-actions"><button type="button" className="button button-primary" onClick={openAddLink}>Añadir enlace</button><button type="button" className="button button-secondary" aria-pressed={editingSections.links} aria-controls="resource-links-list" onClick={() => toggleResourceEditing('link')}>{editingSections.links ? 'Finalizar edición' : 'Editar'}</button></div>}</div>
      <ul className="resource-list" id="resource-links-list">
        {externalLinks.map((item) => <li key={item.id} className="resource-managed-item"><div className="resource-row-main"><a className="resource-list-item" href={item.url || item.href} target="_blank" rel="noopener noreferrer"><span className="resource-list-icon"><Icon name="external" size={17} /></span><span className="resource-list-label">{resourceName(item)}</span><span className="resource-list-hint">Pestaña nueva <Icon name="external" size={14} /></span></a>{adminActions(item)}</div></li>)}
      </ul>
    </section>
    <ResizableDialog kind="resource-management" ref={dialogRef} className="opportunity-dialog compact-dialog resource-dialog" aria-labelledby="resource-dialog-title" aria-describedby={modal?.mode === 'delete' ? 'resource-delete-description resource-delete-identity resource-delete-warning' : undefined} onCancel={(event) => { event.preventDefault(); if (!busy) setModal(null); }}>
      {modal?.mode === 'delete' ? <div className="dialog-body resource-delete-confirmation">
        <div className="dialog-heading resource-delete-heading">
          <div className="resource-delete-heading-main">
            <span className="resource-delete-mark" aria-hidden="true">!</span>
            <div className="resource-delete-heading-copy"><span className="eyebrow resource-delete-eyebrow">CONFIRMACIÓN DE ELIMINACIÓN</span><h2 id="resource-dialog-title">Eliminar recurso</h2></div>
          </div>
          <button type="button" className="icon-button" aria-label="Cerrar" onClick={() => setModal(null)} disabled={busy}><Icon name="close" /></button>
        </div>
        <p className="resource-delete-intro" id="resource-delete-description">Vas a eliminar este recurso de la biblioteca:</p>
        <div className="resource-delete-identity" id="resource-delete-identity"><span>{modal.item.kind === 'document' ? 'Documento interno' : 'Enlace externo'}</span><strong>{resourceName(modal.item)}</strong></div>
        <p className="resource-delete-warning" id="resource-delete-warning">Esta acción no se puede deshacer.</p>
        <div className="dialog-actions resource-delete-actions">
          <button type="button" className="button button-secondary" onClick={() => setModal(null)} disabled={busy}>Cancelar</button>
          <button type="button" className="button button-danger-solid resource-delete-confirm-button" onClick={() => void deleteResource()} disabled={busy}>{busy ? 'Eliminando…' : 'Eliminar recurso'}</button>
        </div>
      </div>
        : modal && <form onSubmit={submitResourceForm} noValidate>
          <div className="dialog-heading"><div><span className="eyebrow">RECURSOS</span><h2 id="resource-dialog-title">{modal.mode === 'add-document' ? 'Añadir documento interno' : modal.mode === 'add-link' ? 'Añadir enlace externo' : modal.item.kind === 'link' ? 'Editar enlace externo' : 'Editar documento interno'}</h2><p>{modal.mode === 'edit' ? 'Actualiza los datos visibles sin cambiar la identidad del recurso.' : 'Los campos marcados como obligatorios deben completarse.'}</p></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={() => setModal(null)} disabled={busy}><Icon name="close" /></button></div>
          <div className="resource-modal-fields">
            <label className="form-field">{modal.mode === 'add-link' || (modal.mode === 'edit' && modal.item.kind === 'link') ? 'Título del enlace' : 'Título para mostrar'}<input autoFocus type="text" value={form.title} maxLength="200" onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} required /></label>
            {(modal.mode === 'add-link' || (modal.mode === 'edit' && modal.item.kind === 'link')) && <label className="form-field">URL<input type="url" value={form.url} onChange={(event) => setForm((current) => ({ ...current, url: event.target.value }))} placeholder="https://…" maxLength="2048" required /></label>}
            {(modal.mode === 'add-document' || (modal.mode === 'edit' && modal.item.kind === 'document')) && <label className="form-field">{modal.mode === 'edit' ? 'Reemplazar archivo (opcional)' : 'Archivo'}<input type="file" accept={modal.mode === 'edit' && modal.item.builtin ? '.html,.htm' : '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.rtf,.csv,.txt,.html,.htm'} onChange={(event) => modal.mode === 'edit' ? setReplacementFile(event.target.files?.[0] || null) : setForm((current) => ({ ...current, file: event.target.files?.[0] || null }))} required={modal.mode === 'add-document'} /></label>}
            {modal.mode === 'add-document' && <small className="resource-modal-hint">PDF, Office, RTF, CSV, texto y HTML · máximo 20 MB.</small>}
            {modal.mode === 'edit' && modal.item.kind === 'document' && <small className="resource-modal-hint">El título es independiente del nombre del archivo. Al reemplazarlo se conserva el identificador del recurso.</small>}
          </div>
          <div className="dialog-actions resource-modal-actions">{modal.mode === 'edit' && <button type="button" className="button button-secondary resource-delete-button" onClick={() => requestDelete(modal.item)} disabled={busy}>Eliminar</button>}<button type="button" className="button button-secondary" onClick={() => setModal(null)} disabled={busy}>Cancelar</button><button className="button button-primary" type="submit" disabled={busy || ((modal.mode === 'add-document') && !form.file) || ((modal.mode === 'add-link' || (modal.mode === 'edit' && modal.item.kind === 'link')) && !form.url.trim())}>{busy ? 'Guardando…' : modal.mode === 'edit' ? 'Guardar cambios' : 'Añadir recurso'}</button></div>
        </form>}
    </ResizableDialog>
  </div>;
}

/** Uploaded HTML is only loaded from the isolated preview endpoint in a fully sandboxed frame. */
function UploadedHtmlPreviewPage({ document, onBack }) {
  const [loaded, setLoaded] = useState(false);
  return <>
    <div className="resource-page-bar">
      <button type="button" className="button button-secondary back-button" onClick={onBack} aria-label="Volver al listado de Recursos"><Icon name="back" size={16} /> <span>Volver</span></button>
      <span className="resource-page-title">{document.displayTitle || document.fileName}</span>
    </div>
    <section className="resource-page" aria-busy={!loaded}>
      {!loaded && <div className="resource-loading" role="status"><span className="resource-spinner" aria-hidden="true" />Cargando vista previa…</div>}
      <iframe className={`resource-frame${loaded ? ' loaded' : ''}`} src={`/api/resources/previews/${encodeURIComponent(document.id)}`} title={document.displayTitle || document.fileName} sandbox="" onLoad={() => setLoaded(true)} />
    </section>
  </>;
}

/** An internal document from /resources/, embedded full size with a loading state. */
function ResourcePage({ title, src, sandbox = false, onBack }) {
  const [loaded, setLoaded] = useState(false);
  return <>
    <div className="resource-page-bar">
      <button type="button" className="button button-secondary back-button" onClick={onBack} aria-label="Volver al listado de Recursos"><Icon name="back" size={16} /> <span>Volver</span></button>
      <span className="resource-page-title">{title}</span>
    </div>
    <section className="resource-page" aria-busy={!loaded}>
      {!loaded && <div className="resource-loading" role="status"><span className="resource-spinner" aria-hidden="true" />Cargando documento…</div>}
      <iframe className={`resource-frame${loaded ? ' loaded' : ''}`} src={src} title={title} sandbox={sandbox ? '' : undefined} onLoad={() => setLoaded(true)} />
    </section>
  </>;
}

function SecondaryPage({ page, title, subtitle, onCreateAgreement, onQueryChange, clients, towers, services, serviceYears, activeServiceYear, onSelectServiceYear, onNewServiceYear, onDeleteYear, lobs, people, initiatives, agreements, agreementNavigation, query = '', onNavigate, onOpenTrainingSection, user, homeKpis, kpiYear, kpiYears, kpiDeliveryType, onKpiYearChange, onKpiDeliveryTypeChange, opportunityBreakdownOpen, onToggleOpportunityBreakdown, opportunities = [], deliveryProjects = [], actionsVersion = 0, onOpenEvent, onLogout, onChangePassword, onEditInitiative, onEditMaster, onDeactivateMaster, onDeleteMaster, onEditAgreement, onDeleteAgreement }) {
  if (page === 'home') return <section className="secondary-home"><div className="welcome-panel"><div><h2>Buen día, {user?.name?.split(' ')[0] || 'equipo'}</h2></div>{(!user?.permissions || hasPermission(user.permissions, 'opportunities', 'view')) && <button className="button button-primary" onClick={() => onNavigate('pipeline', { view: 'table' })}>Ir a oportunidades <Icon name="arrow" size={16} /></button>}</div><KpiControls kpiYear={kpiYear} kpiYears={kpiYears} deliveryType={kpiDeliveryType} onYearChange={onKpiYearChange} onDeliveryTypeChange={onKpiDeliveryTypeChange} /><PipelineKpiCards kpis={homeKpis} kpiYear={kpiYear} kpiDeliveryType={kpiDeliveryType} onNavigate={onNavigate} opportunityBreakdownOpen={opportunityBreakdownOpen} onToggleOpportunityBreakdown={onToggleOpportunityBreakdown} /><UpcomingActionsPanel initiatives={initiatives} opportunities={opportunities} agreements={agreements} deliveryProjects={deliveryProjects} clients={clients} people={people} actionsVersion={actionsVersion} onOpenEvent={onOpenEvent} onNavigate={onNavigate} onOpenTrainingSection={onOpenTrainingSection} /></section>;
  if (page === 'settings') return <div className="settings-note"><div className="kpi-icon blue"><Icon name="settings" /></div><div><h2>Cuenta y sesión</h2><dl className="account-details"><div><dt>Nombre</dt><dd>{user?.name}</dd></div><div><dt>Correo electrónico</dt><dd>{user?.email}</dd></div><div><dt>Perfil</dt><dd>{user?.profile?.name || (user?.role === 'admin' ? 'Administrador' : 'Miembro')}</dd></div></dl><p className="settings-help">El tablero es compartido por el equipo. Lo que puedes consultar, crear, modificar, eliminar o exportar en cada módulo depende de tu perfil de acceso, que gestiona un administrador en «Usuarios y perfiles». Cada acción sobre una tarjeta queda registrada en su historial.</p><div className="settings-actions"><button className="button button-secondary" onClick={onChangePassword}>Cambiar contraseña</button><button className="button button-secondary" onClick={onLogout}>Cerrar sesión</button></div></div></div>;
  if (page === 'clients') return <MasterPanel title="Clientes" records={clients} kind="clients" headers={['Cliente', 'Sector']} linkSources={{ opportunities, initiatives, agreements, deliveryProjects }} onEdit={onEditMaster} onDeactivate={onDeactivateMaster} onDelete={onDeleteMaster} />;
  if (page === 'towers') return <MasterPanel title="Towers" records={towers} kind="towers" headers={['Tower', 'Responsable', 'LoB']} onEdit={onEditMaster} onDelete={onDeleteMaster} />;
  if (page === 'services') return <ServicesPanel services={services} serviceYears={serviceYears} activeYear={activeServiceYear} onSelectYear={onSelectServiceYear} onNewYear={onNewServiceYear} onDeleteYear={onDeleteYear} onEdit={onEditMaster} onDeactivate={onDeactivateMaster} onDelete={onDeleteMaster} />;
  if (page === 'lobs') return <MasterPanel title="LoB" records={lobs} kind="lobs" headers={['LoB', 'Descripción']} onEdit={onEditMaster} onDeactivate={onDeactivateMaster} onDelete={onDeleteMaster} />;
  if (page === 'people') return <MasterPanel title="Responsables" records={people} kind="people" headers={['Nombre', 'Correo electrónico']} onEdit={onEditMaster} onDeactivate={onDeactivateMaster} onDelete={onDeleteMaster} />;
  if (page === 'proposals') return <DataPanel tableId="proposals" types={['text', 'text', 'text', 'text', 'amount', 'text', 'text']} title="Preventa y estimaciones" description="Cada propuesta conserva su propio estado y queda vinculada a una oportunidad cuando existe." headers={['ID', 'Propuesta / estimación', 'Cliente', 'Tipo', 'Importe', 'Estado', 'Oportunidad vinculada']} rows={proposals.map((item) => [item.id, item.title, item.client, item.type, item.amount, item.status, item.opportunity])} />;
  if (page === 'agreements') return <AgreementPanel title={title} subtitle={subtitle} onCreate={onCreateAgreement} agreements={agreements} query={query} onQueryChange={onQueryChange} filters={agreementNavigation?.filters} clients={clients} people={people} onEdit={onEditAgreement} onDelete={onDeleteAgreement} />;
  return null;
}

function DataPanel({ tableId, title, description, headers, types = [], rows }) {
  return <section className="secondary-panel"><div className="secondary-panel-heading"><div><h2>{title}</h2><p>{description}</p></div><span className="record-count">{rows.length} registros</span></div><div className="table-wrap"><DataTable tableId={tableId} className="data-table secondary-table" rowKey={(row, index) => `${row[0]}-${index}`} rows={rows} columns={headers.map((heading, cellIndex) => ({
    id: `col-${cellIndex}`,
    label: heading,
    type: types[cellIndex] || 'text',
    value: (row) => row[cellIndex],
    render: (row) => (cellIndex === row.length - 1 ? <span className={`status-pill ${String(row[cellIndex]).toLowerCase().includes('vigente') || row[cellIndex] === 'Activo' || row[cellIndex] === 'Ganada' ? 'green' : 'violet'}`}>{row[cellIndex]}</span> : row[cellIndex]),
  }))} /></div><div className="panel-footnote"><span className="info-mark">i</span> Los datos de propuestas y estimaciones se conservan como referencia mientras se define su gestión persistente.</div></section>;
}

function OpportunityManagementPanel({ opportunities, onEdit, loading, error, onRetry, archivedView, onRestore, onArchive, onDelete }) {
  const access = useModuleAccess();
  return <section className="secondary-panel opportunity-management-panel">
    {loading && <div className="board-state"><p>{archivedView ? 'Cargando oportunidades archivadas…' : 'Cargando oportunidades…'}</p></div>}
    {error && <div className="board-state"><p>No se pudieron cargar las oportunidades.</p><button className="button button-secondary" onClick={onRetry}>Reintentar</button></div>}
    {!loading && !error && <div className="table-wrap"><DataTable tableId="opportunities" className="data-table opportunity-management-table" rows={opportunities} columns={[
      { id: 'id', label: 'ID interno', value: (item) => item.id },
      { id: 'number', label: 'N.º externo', value: (item) => item.number },
      { id: 'registryId', label: 'ICRM', value: (item) => item.registryId },
      { id: 'title', label: 'Oportunidad', value: (item) => item.title, render: (item) => <button className="table-title" onClick={() => onEdit(item)} disabled={archivedView}><strong className="table-object-title">{item.title}</strong></button> },
      { id: 'account', label: 'Cliente', value: (item) => item.account, render: (item) => item.account || <span className="muted-text">{NO_CLIENT_LABEL}</span> },
      { id: 'stage', label: 'Etapa', type: 'number', value: stageOrder, cellClassName: 'compact-stage-cell', render: (item) => <CompactStageProgress stages={stages} selectedStage={item.stage} /> },
      { id: 'outcome', label: 'Resultado', value: outcomeSortLabel, render: (item) => <OutcomeCell outcome={item.outcome} /> },
      { id: 'opportunityType', label: 'Tipo', value: typeSortLabel, render: (item) => <OpportunityTypePill type={item.opportunityType} /> },
      { id: 'tower', label: 'Tower', value: (item) => item.tower },
      { id: 'owner', label: 'Responsable', value: (item) => item.owner },
      { id: 'assignedUserName', label: 'Asignado a', value: (item) => item.assignedUserName },
      { id: 'bidManager', label: 'Responsable de propuestas', value: (item) => item.bidManager },
      { id: 'amount', label: 'Importe', type: 'amount', value: (item) => item.amount, render: (item) => item.amount, cellClassName: 'table-amount' },
      { id: 'qaPercent', label: 'QA %', type: 'percent', value: (item) => Number(item.qaPercent || 0), render: (item) => `${Number(item.qaPercent || 0)}%` },
      { id: 'due', label: 'Próximo hito', type: 'date', value: (item) => item.due },
      { id: 'nextActionDate', label: 'Próxima acción', type: 'date', value: (item) => item.nextActionDate, render: (item) => <NextActionDate record={item} recordType="opportunity" archived={archivedView} /> },
      { id: 'closureReason', label: 'Motivo de cierre', value: (item) => item.closureReason },
      { id: 'deliveryDeadline', label: 'Fecha límite de entrega', type: 'date', value: (item) => item.deliveryDeadline },
      { id: 'resolutionDate', label: 'Fecha resolución', type: 'date', value: (item) => item.resolutionDate },
      { id: 'startDate', label: 'Fecha inicio', type: 'date', value: (item) => item.startDate },
      { id: 'endDate', label: 'Fecha fin', type: 'date', value: (item) => item.endDate },
      { id: 'marketScope', label: 'Ámbito', value: (item) => marketScopeLabel(item.marketScope) },
      { id: 'contractType', label: 'Tipo de contrato', value: (item) => contractTypeLabel(item.contractType) },
      { id: 'serviceType', label: 'Tipo de servicio', value: (item) => serviceTypeLabel(item.serviceType) },
      { id: 'aiScore', label: 'Scoring IA', type: 'number', value: (item) => item.aiScore, render: (item) => formatAiScore(item.aiScore) },
      { id: 'reusable', label: 'Reutilizable', value: (item) => (item.reusable ? 'Sí' : 'No') },
      { id: 'addedValue', label: 'Valor añadido', type: 'amount', value: (item) => item.addedValue, render: (item) => item.addedValue, cellClassName: 'table-amount' },
      { id: 'servicesAddedValue', label: 'VA Servicios', type: 'amount', value: (item) => item.servicesAddedValue, render: (item) => item.servicesAddedValue, cellClassName: 'table-amount' },
    ]} onRowClick={archivedView ? null : onEdit} rowAriaLabel={archivedView ? null : (item) => `Editar ${item.title}`} actions={{ label: 'Acciones', className: 'master-actions', render: (item) => <>{archivedView ? access.canEdit && <button className="button button-secondary" onClick={() => onRestore(item)}>Restaurar</button> : <><button className="button button-secondary" onClick={() => onEdit(item)}>{access.canEdit ? 'Editar' : 'Ver'}</button>{access.canEdit && <button className="button button-secondary" onClick={() => onArchive(item)}>Archivar</button>}</>}{access.canDelete && <button className="button button-secondary button-danger" onClick={() => onDelete(item)}>Eliminar</button>}</> }} />
    {opportunities.length === 0 && <div className="empty-state opportunity-empty-state"><p>{archivedView ? 'No hay oportunidades archivadas que coincidan con los filtros.' : 'No hay oportunidades que coincidan con los filtros.'}</p></div>}
    </div>}
  </section>;
}

function InitiativeBoard({ page, title, subtitle, onCreate, initiatives, archivedInitiatives, archivedView, archivedLoading, onToggleArchived, onRestore, query, onQueryChange, initiativeNavigation, expandedColumns, onToggleColumn, onEdit, onMove, onArchive, onDelete }) {
  const [statusFilter, setStatusFilter] = useState('all');
  const [reportFilters, setReportFilters] = useState({});
  // A report card supplies the destination filter; every other navigation resets it to "all".
  useEffect(() => {
    setReportFilters(initiativeNavigation?.filters || {});
    setStatusFilter(initiativeNavigation?.filters?.statusFilter || initiativeNavigation?.statusFilter || 'all');
  }, [initiativeNavigation]);
  // Cross-Selling is always a table; Iniciativas offers Kanban / Lista / Tabla, persisted per page.
  const tableOnly = page === 'crossSelling';
  const [selectedView, setSelectedView] = useState(() => loadViewMode('initiatives'));
  const view = tableOnly ? 'table' : selectedView;
  const changeView = (next) => {
    setSelectedView(next);
    saveViewMode('initiatives', next);
  };
  const records = archivedView ? archivedInitiatives : initiatives;
  const rows = filterInitiativeRecords(records, { page, ...reportFilters, statusFilter, query }).map(toInitiativeRecord);
  const searching = Boolean(query.trim());
  const headingTitle = archivedView ? `${title} · archivadas` : title;
  const filtering = searching || statusFilter !== 'all' || Object.keys(reportFilters).length > 0;
  const emptyMessage = archivedView
    ? (filtering ? 'No hay iniciativas archivadas que coincidan con los filtros.' : 'Todavía no hay iniciativas archivadas.')
    : (filtering ? 'No hay iniciativas que coincidan con los filtros.' : 'Todavía no hay iniciativas.');
  // Archived records are never active; the count separates active from completed otherwise.
  const countLabel = archivedView ? `${rows.length} registros` : initiativeCountLabel(rows);
  const editRecord = (record) => onEdit(record.sourceRecord);
  let content;
  // Archived records always render as a table with Restaurar / Eliminar, whatever the view.
  if (archivedView || view === 'table') {
    content = <InitiativeTable tableId={`${tableOnly ? 'cross-selling' : 'initiatives'}${archivedView ? '-archived' : '-table'}`} rows={rows} archived={archivedView} emptyMessage={emptyMessage} onEdit={editRecord} onArchive={onArchive} onDelete={onDelete} onRestore={(record) => onRestore(record.sourceRecord)} />;
  } else if (view === 'list') {
    content = <InitiativeList rows={rows} emptyMessage={emptyMessage} onEdit={editRecord} />;
  } else {
    content = <Kanban cards={rows} allCards={rows} stageList={initiativeStages} expandedColumns={expandedColumns} onToggleColumn={onToggleColumn} onEdit={editRecord} onMove={onMove} onArchive={onArchive} onDelete={onDelete} />;
  }
  return <>
    <PageHeader title={headingTitle} subtitle={subtitle} countLabel={countLabel} actions={<>{!tableOnly && <ViewSwitch value={view} onChange={changeView} />}{onCreate && <button type="button" className="button button-primary" onClick={onCreate}><Icon name="plus" size={17} /> Nueva iniciativa</button>}</>} />
    <section className="secondary-panel initiative-board-panel">
    <div className="record-filters-toolbar">
      <SearchBox value={query} onChange={onQueryChange} label={`Buscar en ${title}`} placeholder="Buscar iniciativas…" />
      <label className="filter-select"><span className="sr-only">Filtrar por estado operativo</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>{INITIATIVE_STATUS_FILTERS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
      <button className="button button-secondary" onClick={onToggleArchived} aria-pressed={archivedView}>{archivedView ? 'Ver activas' : 'Ver archivadas'}</button>
    </div>
    {archivedLoading && <div className="board-state"><p>Cargando iniciativas archivadas…</p></div>}
    {content}
    </section>
  </>;
}

/** Compact initiative rows, mirroring the CRM QE list view. */
function InitiativeList({ rows, emptyMessage, onEdit }) {
  return <div className="list-view">{rows.map((item) => { const urgency = describeInitiativeUrgency(item); return <button type="button" className={`list-row initiative-list-row${urgency.level !== 'none' ? ` urgency-${urgency.level}` : ''}`} key={item.id} onClick={() => onEdit(item)}><span className="list-accent" /><span className="list-main"><small>{item.id} <span>·</span> {item.account}</small><strong>{item.title}</strong></span><CompactStageProgress stages={initiativeStages} selectedStage={item.stage} /><span className={`priority-text ${String(item.priority).toLowerCase()}`}>{item.priority}</span><span className="list-date"><Icon name="calendar" size={14} />{item.nextActionDate || 'Sin próxima acción'}{urgency.label && <span className={`urgency-cue ${urgency.level}`}>{urgency.label}</span>}</span><span className="table-owner">{item.assignedUserName ? <><Avatar name={item.assignedUserName} compact />{item.assignedUserName}</> : 'Sin asignar'}</span><Icon name="chevron" size={16} /></button>; })}{rows.length === 0 && <p className="empty-state">{emptyMessage}</p>}</div>;
}

/** Initiative table shared by Iniciativas (Tabla view and archived) and Cross-Selling. */
function InitiativeTable({ tableId, rows, archived, emptyMessage, onEdit, onArchive, onDelete, onRestore }) {
  const access = useModuleAccess();
  const columns = [
    { id: 'id', label: 'ID', value: (item) => item.id },
    { id: 'title', label: 'Iniciativa', value: (item) => item.title, render: (item) => (archived ? <strong className="table-object-title">{item.title}</strong> : <button className="table-title" onClick={() => onEdit(item)}><strong className="table-object-title">{item.title}</strong></button>) },
    { id: 'category', label: 'Categoría', value: (item) => item.categoryLabel },
    { id: 'account', label: 'Cliente', value: (item) => item.clientName },
    { id: 'stage', label: 'Etapa', type: 'number', value: (item) => initiativeStages.findIndex((stage) => stage.id === item.stage), cellClassName: 'compact-stage-cell', render: (item) => <CompactStageProgress stages={initiativeStages} selectedStage={item.stage} /> },
    { id: 'status', label: 'Estado operativo', value: (item) => item.statusLabel },
    { id: 'priority', label: 'Prioridad', type: 'number', value: (item) => priorityOrder(item.priority), render: (item) => item.priority },
    { id: 'nextActionDate', label: 'Fecha próxima acción', type: 'date', value: (item) => item.nextActionDate, render: (item) => <NextActionDate record={item} recordType="initiative" archived={archived} /> },
    { id: 'lobs', label: 'LoB', value: (item) => (item.lobs || []).map((lob) => lob.name).join(', ') },
    { id: 'towers', label: 'Towers', value: (item) => (item.towers || []).map((tower) => tower.name).join(', ') },
    { id: 'services', label: 'Servicios', value: (item) => item.servicesLabel },
    { id: 'assignedUserName', label: 'Asignado a', value: (item) => item.assignedUserName },
    { id: 'links', label: 'Enlaces', type: 'number', value: (item) => item.linkCount, render: (item) => <WorkspaceLinkList links={item.links} /> },
    { id: 'generatedOpportunities', label: 'Oportunidades generadas', type: 'number', value: (item) => item.generatedOpportunityCount, render: (item) => String(item.generatedOpportunityCount) },
    { id: 'createdAt', label: 'Creada', type: 'date', value: (item) => item.createdAt, render: (item) => (item.createdAt ? new Date(item.createdAt).toLocaleDateString('es-ES') : '—') },
    ...(archived ? [{ id: 'archivedBy', label: 'Archivada por', value: (item) => item.archivedByName }] : []),
  ];
  return <div className="table-wrap"><DataTable tableId={tableId} className="data-table initiative-table" rows={rows} columns={columns} onRowClick={archived ? null : onEdit} rowAriaLabel={archived ? null : (item) => `Editar ${item.title}`} actions={{ label: 'Acciones', className: 'master-actions', render: (item) => <>{archived ? access.canEdit && <button className="button button-secondary" onClick={() => onRestore(item)}>Restaurar</button> : <><button className="button button-secondary" onClick={() => onEdit(item)}>{access.canEdit ? 'Editar' : 'Ver'}</button>{access.canEdit && <button className="button button-secondary" onClick={() => onArchive(item)}>Archivar</button>}</>}{access.canDelete && <button className="button button-secondary button-danger" onClick={() => onDelete(item)}>Eliminar</button>}</> }} />{rows.length === 0 && <p className="empty-state">{emptyMessage}</p>}</div>;
}

/**
 * Euro input with live thousands formatting ("125.000,50") that keeps the caret after the same
 * digit while typing; trailing commas are dropped on blur.
 */
function MoneyInput({ value, onChange, placeholder, required = false, disabled, inputProps = {} }) {
  const inputRef = useRef(null);
  const handleChange = (event) => {
    const input = event.target;
    const caret = input.selectionStart ?? input.value.length;
    const digitsBefore = input.value.slice(0, caret).replace(/[^0-9,]/g, '').length;
    const formatted = formatAmountInput(input.value);
    onChange(formatted, true);
    window.requestAnimationFrame(() => {
      const field = inputRef.current;
      if (!field) return;
      let position = 0;
      let seen = 0;
      while (position < formatted.length && seen < digitsBefore) {
        if (/[0-9,]/.test(formatted[position])) seen += 1;
        position += 1;
      }
      field.setSelectionRange(position, position);
    });
  };
  const handleBlur = () => onChange(formatAmountInput(value.replace(/,+$/, '')), false);
  return <span className="amount-field"><input ref={inputRef} value={value} onChange={handleChange} onBlur={handleBlur} inputMode="decimal" autoComplete="off" placeholder={placeholder} required={required} disabled={disabled} {...inputProps} /><span className="amount-suffix" aria-hidden="true">{AMOUNT_CURRENCY}</span></span>;
}

/** Display-only progress across the entity's ordered Kanban stages. */
function StageProgress({ stages: stageList, selectedStage }) {
  const selectedIndex = stageList.findIndex((stage) => stage.id === selectedStage);
  return <span className="stage-progress" role="img" aria-label={`Etapa actual: ${stageList[selectedIndex]?.label || 'Sin definir'}`}>
    {stageList.map((stage, index) => <span key={stage.id} className={`stage-progress-segment${index < selectedIndex ? ' previous' : index === selectedIndex ? ' selected' : ''}`} title={stage.label} />)}
  </span>;
}

/** Compact list/table stage display: the ordered progress bar plus its current semantic label. */
function CompactStageProgress({ stages: stageList, selectedStage }) {
  const current = stageList.find((stage) => stage.id === selectedStage);
  return <span className="compact-stage-progress">
    <StageProgress stages={stageList} selectedStage={selectedStage} />
    <span className={`status-pill compact-stage-chip ${current?.tone || 'gray'}`} title={current?.label || 'Sin definir'}>{current?.label || 'Sin definir'}</span>
  </span>;
}

function OpportunityDialog({ record, milestones = null, onMilestonesChange, users = [], clients, towers, services, currentServiceYear, lobs, people, initiatives, onQuickCreate, onClose, onSave, saving, saveError, historyRefresh, onHistoryChange, currentUserId = '', focusComments = false, onNextActionDateSynced }) {
  const opportunityAccess = useModuleAccess('opportunities');
  // True while a pending action has a due date: the server then derives "Fecha de próxima acción".
  const [nextActionDerived, setNextActionDerived] = useState(false);
  const dialogRef = useRef(null);
  const isEditing = Boolean(record.id);
  // Opened from an initiative's "Crear oportunidad": origin and source are fixed by the flow.
  const isConversion = !isEditing && Boolean(record.convertFromInitiativeId);
  const [form, setForm] = useState({
    id: record.id || '',
    title: record.title || '', account: record.account || '',
    stage: record.stage || 'prospecting', tower: record.tower || '', owner: record.owner || '',
    due: record.due || '', tags: record.tags || [], number: record.number || '',
    clientId: record.clientId || '', ownerId: record.ownerId || '', bidManagerId: record.bidManagerId || '', qaPercent: record.qaPercent ?? 0, closureReason: record.closureReason || '',
    origin: record.origin || '', probability: record.probability === null || record.probability === undefined ? '' : String(record.probability),
    resolutionDate: record.resolutionDate || '', nextMilestone: record.nextMilestone || '', nextMilestoneDate: record.nextMilestoneDate || '',
    nextActionDate: record.nextActionDate || '',
    deliveryType: record.deliveryType || '',
    deliveryDeadline: record.deliveryDeadline || '', startDate: record.startDate || '', endDate: record.endDate || '',
    aiScore: formatAiScore(record.aiScore), reusable: Boolean(record.reusable), reusableReason: record.reusableReason || '',
    marketScope: record.marketScope || '', contractType: record.contractType || '', serviceType: record.serviceType || '',
    need: record.need || '', initiativeId: record.initiativeId || '', outcome: record.outcome || '', pep: record.pep || '',
    opportunityType: record.opportunityType || '',
    registryId: record.registryId || '',
    assignedUserId: record.assignedUserId || '',
    towerIds: (record.towers || []).map((item) => item.id),
    lobIds: (record.lobs || []).map((item) => item.id),
    serviceIds: (record.services || []).map((item) => item.id),
    links: toWorkspaceLinkForm(record.links),
  });
  const [amountText, setAmountText] = useState(() => formatAmountInput(record.amount || ''));
  const [addedValueText, setAddedValueText] = useState(() => formatAmountInput(record.addedValue || ''));
  const [servicesAddedValueText, setServicesAddedValueText] = useState(() => formatAmountInput(record.servicesAddedValue || ''));
  const [error, setError] = useState('');
  const [milestoneDateError, setMilestoneDateError] = useState('');
  const [milestoneDateSaving, setMilestoneDateSaving] = useState(false);
  const fieldErrors = useFieldErrors();
  // "Próximo hito" comes from the earliest dated milestone in "Notas y acciones". Until those
  // milestones load, the legacy saved values stay visible and are preserved on save.
  const publishedMilestones = milestones?.id === form.id ? milestones.list : null;
  const derivedMilestone = publishedMilestones === null ? null : deriveNextMilestone(publishedMilestones);
  const milestone = derivedMilestone ? derivedMilestone.title : form.nextMilestone.trim();
  const milestoneDate = derivedMilestone ? derivedMilestone.date : form.nextMilestoneDate.trim();
  const selectedMilestone = publishedMilestones?.reduce((earliest, item) => {
    const date = String(item?.dueDate ?? '').trim();
    return isIsoDate(date) && (!earliest || date < String(earliest.dueDate ?? '').trim()) ? item : earliest;
  }, null) || null;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  const update = (field, value) => {
    const required = new Set(['title', 'opportunityType', 'clientId', 'ownerId', 'towerIds']);
    if (form.stage === 'result') ['outcome', 'resolutionDate', ...(form.outcome !== 'won' ? ['closureReason'] : [])].forEach((key) => required.add(key));
    if (form.reusable) required.add('reusableReason');
    const missing = Array.isArray(value) ? value.length === 0 : String(value ?? '').trim() === '';
    if (!required.has(field) || !missing) fieldErrors.clear(field);
    setForm((current) => ({ ...current, [field]: value }));
  };
  const changeMilestoneDate = async (date) => {
    if (!selectedMilestone || readOnly || milestoneDateSaving) return;
    setMilestoneDateSaving(true);
    setMilestoneDateError('');
    try {
      const { milestone: saved } = await updateMilestone(selectedMilestone.id, { dueDate: date });
      onMilestonesChange?.({ id: form.id, list: (publishedMilestones || []).map((item) => item.id === saved.id ? saved : item) });
    } catch (saveError) {
      setMilestoneDateError(saveError?.message || 'No se pudo actualizar la fecha del hito.');
    } finally { setMilestoneDateSaving(false); }
  };
  // Typing in a money input clears its error; the value-rule errors depend on all three.
  const moneyChange = (field, setText) => (text, typed) => {
    if (typed) {
      if (field !== 'amount' || /\d/.test(text)) fieldErrors.clear(field);
      if (field !== 'servicesAddedValue') fieldErrors.clear('addedValue');
      fieldErrors.clear('servicesAddedValue');
    }
    setText(text);
  };
  const initiativeChoices = originInitiativeOptions(initiatives, form.initiativeId);
  // The list may only hold active initiatives; keep an archived current link selectable.
  if (record.initiativeId && form.initiativeId === record.initiativeId && !initiativeChoices.some((item) => item.id === record.initiativeId)) {
    initiativeChoices.push({ id: record.initiativeId, title: record.initiativeTitle || 'Iniciativa archivada', archivedAt: 'archived' });
  }
  const linkedInitiative = initiativeChoices.find((item) => item.id === form.initiativeId);
  const isResult = form.stage === 'result';
  // Staffing requests need no client and carry a ticket number instead of an opportunity number.
  const probabilityValue = form.probability === '' ? null : Number(form.probability);
  const weightedPreview = probabilityValue === null || Number.isNaN(probabilityValue) ? null : computeWeightedAmount({ amount: amountText, qaPercent: form.qaPercent, probability: probabilityValue });
  const submit = async (event) => {
    event.preventDefault();
    if (saving || milestoneDateSaving) return;
    setError('');
    if (fieldErrors.show(validateOpportunityForm(form, { amountText, addedValueText, servicesAddedValueText, original: record }))) return;
    const amount = parseAmount(amountText);
    const optionalMoney = (text) => (/\d/.test(text) ? formatCurrency(parseAmount(text)) : '');
    const selectedTowers = towers.filter((item) => form.towerIds.includes(item.id));
    try {
      await onSave({
        id: form.id,
        title: form.title.trim(),
        account: clients.find((item) => item.id === form.clientId)?.name || form.account.trim(),
        amount: formatCurrency(amount),
        stage: form.stage,
        tower: selectedTowers[0]?.name || form.tower,
        owner: people.find((item) => item.id === form.ownerId)?.name || form.owner,
        due: milestoneDate || milestone || 'Por definir',
        tags: form.tags,
        number: form.number.trim(), clientId: form.clientId, towerId: '', ownerId: form.ownerId,
        bidManagerId: form.bidManagerId, qaPercent: Number(form.qaPercent), closureReason: form.closureReason.trim(),
        origin: form.origin,
        probability: probabilityValue === null || Number.isNaN(probabilityValue) ? null : probabilityValue,
        resolutionDate: form.resolutionDate,
        nextMilestone: milestone,
        nextMilestoneDate: milestoneDate,
        nextActionDate: form.nextActionDate,
        deliveryType: form.deliveryType,
        deliveryDeadline: form.deliveryDeadline,
        startDate: form.startDate,
        endDate: form.endDate,
        aiScore: parseAiScore(form.aiScore),
        reusable: form.reusable,
        // Unchecking "Reutilizable" clears its reason on save.
        reusableReason: form.reusable ? form.reusableReason.trim() : '',
        marketScope: form.marketScope,
        contractType: form.contractType,
        serviceType: form.serviceType,
        addedValue: optionalMoney(addedValueText),
        servicesAddedValue: optionalMoney(servicesAddedValueText),
        need: form.need.trim(),
        initiativeId: form.initiativeId,
        outcome: isResult ? form.outcome : '',
        pep: form.pep.trim(),
        opportunityType: form.opportunityType,
        registryId: form.registryId.trim(),
        assignedUserId: form.assignedUserId,
        towerIds: form.towerIds,
        lobIds: form.lobIds,
        serviceIds: form.serviceIds,
        links: normalizeWorkspaceLinks(form.links),
      });
    } catch (err) {
      // A validation error naming a field is shown under that field; anything else above the actions.
      const mapped = mapServerFieldError(err, OPPORTUNITY_FORM_FIELDS);
      if (mapped) fieldErrors.show(mapped);
      else setError(err?.message || saveError || 'No se pudo guardar la oportunidad.');
    }
  };

  // Without "Crear/Editar" the dialog opens read-only; notes, actions and comments keep their own rules.
  const readOnly = !opportunityAccess.canEdit;
  return <ResizableDialog kind="opportunity" ref={dialogRef} className="opportunity-dialog stage-dialog" aria-labelledby="dialog-title" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">CRM QE · OPORTUNIDAD</span><h2 id="dialog-title">{isEditing ? 'Editar oportunidad' : 'Nueva oportunidad'}</h2><p>Registra el seguimiento QE. No reemplaza la oportunidad del CRM corporativo.</p></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose} disabled={saving}><Icon name="close" /></button></div>
      <StageProgress stages={stages} selectedStage={form.stage} />
      <fieldset className="dialog-fieldset" disabled={readOnly}>
      <div className="form-grid">
        <FormField form={fieldErrors} field="title" label="Nombre de la oportunidad" required className="wide"><input autoFocus value={form.title} onChange={(event) => update('title', event.target.value)} placeholder="Ej. Modernización de plataforma de datos" required disabled={saving} {...fieldErrors.fieldProps('title')} /></FormField>
        {readOnly && <p className="read-only-note wide">Solo lectura: tu perfil no permite modificar este registro.</p>}
        <FormField form={fieldErrors} field="opportunityType" label="Tipo de oportunidad" required><select value={form.opportunityType} onChange={(event) => update('opportunityType', event.target.value)} aria-required="true" disabled={saving} {...fieldErrors.fieldProps('opportunityType')}><option value="">Selecciona un tipo</option>{opportunityTypes.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}</select>{isEditing && !record.opportunityType && <span className="field-hint">Registro sin tipo: elige uno para guardar los cambios.</span>}</FormField>
        <label className="form-field">{opportunityNumberLabel(form.opportunityType)}<input value={form.number} onChange={(event) => update('number', event.target.value)} placeholder={form.opportunityType === 'staffing' ? 'Identificador del ticket' : 'Identificador externo'} disabled={saving} /></label>
        <FormField form={fieldErrors} field="registryId" label="ICRM"><input value={form.registryId} onChange={(event) => update('registryId', event.target.value)} placeholder="Referencia ICRM" maxLength="120" disabled={saving} {...fieldErrors.fieldProps('registryId')} /><span className="field-hint">Opcional. Referencia del registro en ICRM.</span></FormField>
         <FormField form={fieldErrors} field="clientId" label="Cuenta" required><select value={form.clientId} onChange={(event) => { update('clientId', event.target.value); if (event.target.value) setForm((current) => ({ ...current, account: clients.find((item) => item.id === event.target.value)?.name || current.account })); }} aria-required="true" disabled={saving} {...fieldErrors.fieldProps('clientId')}><option value="">{form.account || 'Selecciona una cuenta'}</option>{clients.filter((item) => item.active || item.id === form.clientId).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button type="button" className="inline-link" onClick={() => onQuickCreate('clients', (id) => { update('clientId', id); setForm((current) => ({ ...current, clientId: id, account: clients.find((item) => item.id === id)?.name || current.account })); })}>+ Crear cuenta</button></FormField>
        <label className="form-field">Etapa<select value={form.stage} onChange={(event) => { ['resolutionDate', 'outcome', 'closureReason'].forEach(fieldErrors.clear); update('stage', event.target.value); }} disabled={saving}>{stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.label}</option>)}</select></label>
         <label className="form-field">Origen<select value={form.origin} onChange={(event) => { fieldErrors.clear('initiativeId'); setForm((current) => applyOriginChange(current, event.target.value)); }} disabled={saving || isConversion}><option value="">Sin definir</option>{opportunityOrigins.map((origin) => <option key={origin} value={origin}>{origin}</option>)}</select>{form.initiativeId && !form.origin && <span className="field-hint">Se guardará como «Iniciativa interna».</span>}</label>
        {requiresOriginInitiative(form.origin) && <FormField form={fieldErrors} field="initiativeId" label="Iniciativa de origen" required><select value={form.initiativeId} onChange={(event) => update('initiativeId', event.target.value)} aria-required="true" disabled={saving || isConversion} {...fieldErrors.fieldProps('initiativeId')}><option value="">Selecciona una iniciativa</option>{initiativeChoices.map((item) => <option key={item.id} value={item.id}>{item.id} · {item.title}{item.archivedAt ? ' (archivada)' : ''}</option>)}</select><span className="field-hint">{linkedInitiative ? `Vinculada a ${linkedInitiative.id} · ${linkedInitiative.title}. ` : ''}{isConversion ? 'Al guardar esta oportunidad, la iniciativa se marcará como Completada.' : 'Los ciclos de vida de la iniciativa y la oportunidad son independientes.'}</span></FormField>}
         <FormField form={fieldErrors} field="ownerId" label="Responsable" required><select value={form.ownerId} onChange={(event) => update('ownerId', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('ownerId')}><option value="">{form.owner || 'Selecciona un responsable'}</option>{people.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button type="button" className="inline-link" onClick={() => onQuickCreate('people', (id) => update('ownerId', id))}>+ Crear responsable</button></FormField>
        <AssigneeField value={form.assignedUserId} users={users} onChange={(value) => update('assignedUserId', value)} disabled={saving} />
         <label className="form-field">Responsable de propuestas<select value={form.bidManagerId} onChange={(event) => update('bidManagerId', event.target.value)} disabled={saving}><option value="">Sin asignar</option>{people.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><button type="button" className="inline-link" onClick={() => onQuickCreate('people', (id) => update('bidManagerId', id))}>+ Crear responsable</button></label>
        {isResult && <FormField form={fieldErrors} field="outcome" label="Resultado" required><select value={form.outcome} onChange={(event) => update('outcome', event.target.value)} aria-required="true" disabled={saving} {...fieldErrors.fieldProps('outcome')}><option value="">Selecciona un resultado</option>{opportunityOutcomes.map((outcome) => <option key={outcome.id} value={outcome.id}>{outcome.label}</option>)}</select></FormField>}
        {isResult && form.outcome !== 'won' && <FormField form={fieldErrors} field="closureReason" label="Motivo de cierre" required className="wide"><input value={form.closureReason} onChange={(event) => update('closureReason', event.target.value)} maxLength="160" aria-required="true" disabled={saving} {...fieldErrors.fieldProps('closureReason')} /></FormField>}
        {form.outcome === 'won' && <label className="form-field wide">PEP<input value={form.pep} onChange={(event) => update('pep', event.target.value)} placeholder="Identificador PEP" maxLength="160" disabled={saving} /><span className="field-hint">Obligatorio para la etapa Resultado con resultado Ganada. Se conserva si cambia el resultado.</span></label>}
        <label className="form-field wide">Descripción / necesidad<textarea rows="3" value={form.need} onChange={(event) => update('need', event.target.value)} placeholder="Contexto, alcance y necesidad del cliente" maxLength="2000" disabled={saving} /></label>
        <h3 className="form-section-title">Fechas</h3>
        <FormField form={fieldErrors} field="deliveryDeadline" label="Fecha límite de entrega"><input type="date" value={form.deliveryDeadline} onChange={(event) => update('deliveryDeadline', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('deliveryDeadline')} /></FormField>
        <FormField form={fieldErrors} field="resolutionDate" label="Fecha resolución" required={isResult}><input type="date" value={form.resolutionDate} onChange={(event) => update('resolutionDate', event.target.value)} aria-required={isResult ? 'true' : undefined} disabled={saving} {...fieldErrors.fieldProps('resolutionDate')} /></FormField>
        <FormField form={fieldErrors} field="startDate" label="Fecha inicio"><input type="date" value={form.startDate} onChange={(event) => { fieldErrors.clear('endDate'); update('startDate', event.target.value); }} disabled={saving} {...fieldErrors.fieldProps('startDate')} /></FormField>
        <FormField form={fieldErrors} field="endDate" label="Fecha fin"><input type="date" value={form.endDate} min={form.startDate || undefined} onChange={(event) => update('endDate', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('endDate')} /></FormField>
          <label className="form-field">Fecha próximo hito<input type="date" value={milestoneDate} onChange={(event) => void changeMilestoneDate(event.target.value)} disabled={saving || milestoneDateSaving || !selectedMilestone || readOnly} aria-label="Fecha del próximo hito" />{milestoneDateSaving && <span className="field-hint">Guardando fecha…</span>}{milestoneDateError && <span className="field-error" role="alert">{milestoneDateError}</span>}{!selectedMilestone && publishedMilestones !== null && <span className="field-hint">Añade un hito en «Notas y acciones» para definir esta fecha.</span>}{selectedMilestone && <span className="field-hint">Actualiza la fecha del hito «{selectedMilestone.title}» en «Notas y acciones».</span>}</label>
        <FormField form={fieldErrors} field="nextActionDate" label="Fecha de próxima acción"><input type="date" value={form.nextActionDate} onChange={(event) => update('nextActionDate', event.target.value)} disabled={saving || nextActionDerived} {...fieldErrors.fieldProps('nextActionDate')} /><span className="field-hint">{nextActionDerived ? NEXT_ACTION_DERIVED_HINT : 'Opcional. Independiente del próximo hito. Se calcula sola con las acciones pendientes con fecha.'}</span></FormField>
        <h3 className="form-section-title">Clasificación comercial</h3>
         <label className="form-field">Tipo de Delivery<select value={form.deliveryType} onChange={(event) => update('deliveryType', event.target.value)} disabled={saving}><option value="">Sin definir</option>{DELIVERY_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
         <FormField form={fieldErrors} field="marketScope" label="Ámbito"><select value={form.marketScope} onChange={(event) => update('marketScope', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('marketScope')}><option value="">Sin definir</option>{opportunityMarketScopes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></FormField>
        <FormField form={fieldErrors} field="contractType" label="Tipo de contrato"><select value={form.contractType} onChange={(event) => update('contractType', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('contractType')}><option value="">Sin definir</option>{opportunityContractTypes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></FormField>
        <FormField form={fieldErrors} field="serviceType" label="Tipo de servicio"><select value={form.serviceType} onChange={(event) => update('serviceType', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('serviceType')}><option value="">Sin definir</option>{opportunityServiceTypes.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></FormField>
        <FormField form={fieldErrors} field="aiScore" label="Scoring calificación IA"><input value={form.aiScore} onChange={(event) => update('aiScore', event.target.value)} inputMode="decimal" autoComplete="off" placeholder="Ej. 7,5" disabled={saving} {...fieldErrors.fieldProps('aiScore')} /><span className="field-hint">Opcional. De 1 a 10, admite decimales.</span></FormField>
        <label className="form-field wide checkbox-field"><span><input type="checkbox" checked={form.reusable} onChange={(event) => { fieldErrors.clear('reusableReason'); update('reusable', event.target.checked); }} disabled={saving} /> Reutilizable</span></label>
        {form.reusable && <FormField form={fieldErrors} field="reusableReason" label="Motivo" required className="wide"><textarea rows="3" value={form.reusableReason} onChange={(event) => update('reusableReason', event.target.value)} placeholder="Qué se puede reutilizar y en qué contexto" maxLength={REUSABLE_REASON_LIMIT} aria-required="true" disabled={saving} {...fieldErrors.fieldProps('reusableReason')} /></FormField>}
        <h3 className="form-section-title">Importes</h3>
        <FormField form={fieldErrors} field="amount" label="Importe estimado" required><MoneyInput value={amountText} onChange={moneyChange('amount', setAmountText)} placeholder="125.000,00" required disabled={saving} inputProps={fieldErrors.fieldProps('amount')} /><span className="field-hint">Importe estimado de la oportunidad en euros sin IVA.</span></FormField>
        <FormField form={fieldErrors} field="addedValue" label="Valor añadido"><MoneyInput value={addedValueText} onChange={moneyChange('addedValue', setAddedValueText)} placeholder="Sin valor añadido" disabled={saving} inputProps={fieldErrors.fieldProps('addedValue')} /><span className="field-hint">Valor aportado por SEIDOR: servicios profesionales más el margen de hardware, software y licencias. Nunca superior al importe.</span></FormField>
        <FormField form={fieldErrors} field="servicesAddedValue" label="VA Servicios"><MoneyInput value={servicesAddedValueText} onChange={moneyChange('servicesAddedValue', setServicesAddedValueText)} placeholder="Sin VA Servicios" disabled={saving} inputProps={fieldErrors.fieldProps('servicesAddedValue')} /><span className="field-hint">Parte del valor aportado que corresponde a servicios profesionales excluido el coste de servicios subcontratados.</span></FormField>
         <FormField form={fieldErrors} field="qaPercent" label="Participación del equipo QA (%)"><input type="number" min="0" max="100" value={form.qaPercent} onChange={(event) => update('qaPercent', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('qaPercent')} /><span className="field-hint">Alimenta el KPI Pipeline abierto.</span></FormField>
        <FormField form={fieldErrors} field="probability" label="Probabilidad (%)"><input type="number" min="0" max="100" step="1" value={form.probability} onChange={(event) => update('probability', event.target.value)} placeholder="Sin probabilidad" disabled={saving} {...fieldErrors.fieldProps('probability')} /><span className="field-hint">{weightedPreview === null ? 'Sin probabilidad no se calcula el importe ponderado.' : `Importe ponderado (importe QE × probabilidad): ${formatCurrency(weightedPreview)}.`}</span></FormField>
      </div>
      <MultiSelect legend="LoB" hint="Las LoB se asignan de forma manual, sin inferencia desde las towers." options={lobs} selected={form.lobIds} onChange={(ids) => update('lobIds', ids)} disabled={saving} />
       <MultiSelect className="form-field wide ops-multiselect required" legend="Tower" hint={`Una oportunidad puede cubrir varias towers.${form.tower ? ` Valor guardado: ${form.tower}.` : ''}`} options={towers} selected={form.towerIds} onChange={(ids) => update('towerIds', ids)} disabled={saving} invalid={Boolean(fieldErrors.errors.towerIds)} errorId={fieldErrors.errorId('towerIds')}><FieldError form={fieldErrors} field="towerIds" /></MultiSelect>
      <MultiSelect legend="Servicios" hint={`Solo se asignan servicios activos del ejercicio ${currentServiceYear}. Los vínculos de otros ejercicios o inactivos se conservan y se pueden quitar.`} options={buildServiceOptions(services, form.serviceIds, currentServiceYear)} selected={form.serviceIds} onChange={(ids) => update('serviceIds', ids)} disabled={saving} />
      <WorkspaceLinksEditor links={form.links} onChange={(links) => update('links', links)} disabled={saving} />
      </fieldset>
      {isEditing && <CardHistory opportunityId={form.id} refreshKey={historyRefresh} />}
       {isEditing && <RecordActions type="opportunities" id={form.id} onScheduledChange={setNextActionDerived} onMilestonesChange={(list) => onMilestonesChange?.({ id: form.id, list })} onMutation={onHistoryChange} onNextActionDateChange={(date) => { update('nextActionDate', date); onNextActionDateSynced?.(form.id, date); }} />}
       <RecordComments kind="opportunities" id={isEditing ? form.id : ''} users={users} currentUserId={currentUserId} focus={focusComments} onMutation={onHistoryChange} />
      <div className="dialog-hint"><span className="info-mark">i</span> Las propuestas y estimaciones se gestionan como registros independientes vinculados.</div>
      {error && <p className="form-error" role="alert">{error}</p>}
       <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving || milestoneDateSaving}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary" type="submit" disabled={saving || milestoneDateSaving}>{saving || milestoneDateSaving ? 'Guardando…' : (isEditing ? 'Guardar cambios' : 'Crear oportunidad')}</button>}</div>
    </form>
  </ResizableDialog>;
}

function MasterPanel({ title, records, kind, headers, linkSources = null, onEdit, onDeactivate, onDelete }) {
  const access = useModuleAccess('masterData');
  // Clientes: "Vínculos" summarises the records that reference each client (archived ones included).
  const linkCounts = useMemo(() => (kind === 'clients' && linkSources ? clientLinkCounts(linkSources) : null), [kind, linkSources]);
  const columns = { clients: ['name', 'sector'], people: ['name', 'email'], towers: ['name', 'responsibleName', 'lobName'], services: ['name', 'description'], lobs: ['name', 'description'] }[kind];
  const hasLifecycle = kind !== 'towers';
  const description = kind === 'services'
    ? 'Los servicios inactivos no se pueden asignar a nuevos registros, pero siguen visibles en los vínculos existentes. Solo se pueden eliminar los servicios sin vínculos.'
    : kind === 'lobs'
      ? 'Una LoB no se puede desactivar ni eliminar mientras alguna tower u oportunidad la referencie.'
      : hasLifecycle ? 'Desactivar conserva el registro y sus vínculos. Eliminar solo es posible si no tiene vínculos.' : 'Cada tower tiene un responsable asignado. Las towers vinculadas no se pueden eliminar.';
  // Services: the description stays on one truncated line (full text in the tooltip); its detail stays available as an explicit action.
  const isServices = kind === 'services';
  const [detail, setDetail] = useState(null);
  const columnFor = (field, index) => (isServices && field === 'description'
    ? { id: field, label: headers[index], value: (record) => record[field], cellClassName: 'cell-truncate-wrap', render: (record) => (record.description ? <span className="cell-truncate" title={record.description}>{record.description}</span> : '—') }
    : { id: field, label: headers[index], value: (record) => record[field] });
  return <><section className="secondary-panel"><div className="secondary-panel-heading"><div><h2>{title}</h2><p>{description}</p></div><span className="record-count">{records.length} registros</span></div><div className="table-wrap"><DataTable tableId={`master-${kind}`} rows={records} columns={[
    ...columns.map(columnFor),
    ...(linkCounts ? [{ id: 'clientLinks', label: 'Vínculos', type: 'number', value: (record) => linkCounts.get(record.id)?.total || 0, render: (record) => { const label = formatClientLinks(linkCounts.get(record.id)); return <span className={linkCounts.has(record.id) ? 'client-links' : 'client-links client-links-empty'} title={label}>{label}</span>; } }] : []),
    ...(isServices ? [{ id: 'links', label: 'Enlaces', value: (record) => (record.links || []).map((link) => link.title).join(', '), render: (record) => <WorkspaceLinkList links={record.links} /> }] : []),
    ...(hasLifecycle ? [{ id: 'status', label: 'Estado', value: (record) => (record.active ? 'Activo' : 'Inactivo') }] : []),
  ]} onRowClick={(record) => onEdit(kind, record)} rowAriaLabel={(record) => `Editar ${record.name}`} actions={{ label: 'Acciones', className: 'master-actions', render: (record) => <>{isServices && <button className="button button-secondary" onClick={() => setDetail(record)}>Detalles</button>}<button className="button button-secondary" onClick={() => onEdit(kind, record)}>{access.canEdit ? 'Editar' : 'Ver'}</button>{access.canEdit && hasLifecycle && record.active && <button className="button button-secondary" onClick={() => onDeactivate(kind, record)}>Desactivar</button>}{access.canDelete && <button className="button button-secondary button-danger" onClick={() => onDelete(kind, record)}>Eliminar</button>}</> }} />{records.length === 0 && <p className="empty-state">Todavía no hay registros. Crea uno para poder seleccionarlo en iniciativas y oportunidades.</p>}</div></section>{detail && <ServiceDetailsDialog service={detail} onClose={() => setDetail(null)} />}</>;
}

/** Read-only detail of one service of the Datos Maestros catalog. */
function ServiceDetailsDialog({ service, onClose }) {
  return <DetailsDialog eyebrow="DATOS MAESTROS" title={service.name} onClose={onClose} rows={[
    { label: 'ID', value: service.id },
    { label: 'Servicio', value: service.name },
    { label: 'Descripción', value: service.description },
    { label: 'Ejercicio', value: service.year },
    { label: 'Estado', value: service.active ? 'Activo' : 'Inactivo' },
    { label: 'Enlaces', value: <WorkspaceLinkList links={service.links} /> },
    { label: 'Creado', value: formatDateTime(service.createdAt) },
    { label: 'Actualizado', value: formatDateTime(service.updatedAt) },
  ]} />;
}

/** Services of one fiscal year, with year tabs and the new-year action. */
function ServicesPanel({ services, serviceYears, activeYear, onSelectYear, onNewYear, onDeleteYear, onEdit, onDeactivate, onDelete }) {
  const access = useModuleAccess('masterData');
  const years = yearNumbers(serviceYears.years);
  return <div className="service-years">
    <div className="service-year-bar">
      <div className="service-year-tabs" role="tablist" aria-label="Ejercicios">
        {years.map((year) => <button key={year} type="button" role="tab" aria-selected={year === activeYear} className={`button ${year === activeYear ? 'button-primary' : 'button-secondary'}`} onClick={() => onSelectYear(year)}>{year}{year === serviceYears.currentYear ? ' (actual)' : ''}</button>)}
        {years.length === 0 && <span className="field-hint">Todavía no hay ejercicios.</span>}
      </div>
      <div className="service-year-actions">
        {access.canEdit && <button type="button" className="button button-secondary" onClick={onNewYear}><Icon name="plus" size={16} /> Nuevo ejercicio</button>}
        {access.canDelete && activeYear !== null && <button type="button" className="button button-secondary button-danger" onClick={() => onDeleteYear(activeYear)}>Eliminar ejercicio {activeYear}</button>}
      </div>
    </div>
    {activeYear !== null && <p className="field-hint">El ejercicio solo se puede eliminar si no tiene servicios; en ese caso el servidor lo impide y muestra el motivo.</p>}
    {activeYear !== null && !years.includes(serviceYears.currentYear) && <p className="form-error" role="status">No existe el ejercicio {serviceYears.currentYear}: crea el ejercicio (o cópialo del anterior) para poder asignar servicios a iniciativas y oportunidades.</p>}
    <MasterPanel title={activeYear === null ? 'Servicios' : `Servicios ${activeYear}`} records={activeYear === null ? [] : servicesOfYear(services, activeYear)} kind="services" headers={['Servicio', 'Descripción']} onEdit={onEdit} onDeactivate={onDeactivate} onDelete={onDelete} />
  </div>;
}

/** "Nuevo ejercicio": year input plus the option to copy the active services of the previous year. */
function ServiceYearDialog({ years, currentYear, onClose, onSave }) {
  const [year, setYear] = useState(String(suggestNewServiceYear(years, currentYear)));
  const [copyPrevious, setCopyPrevious] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fieldErrors = useFieldErrors();
  const dialogRef = useRef(null);
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  const parsedYear = Number(year);
  const previous = Number.isInteger(parsedYear) ? previousServiceYear(years, parsedYear) : null;
  const submit = async (event) => {
    event.preventDefault(); setError('');
    if (fieldErrors.show(validateServiceYearForm({ year }))) return;
    setSaving(true);
    try { await onSave({ year: parsedYear, copyFromYear: copyPrevious && previous !== null ? previous : null }); }
    catch (err) {
      const mapped = mapServerFieldError(err, SERVICE_YEAR_FORM_FIELDS);
      if (mapped) fieldErrors.show(mapped);
      else setError(err?.message || 'No se pudo crear el ejercicio.');
    }
    finally { setSaving(false); }
  };
  return <ResizableDialog kind="service-year" ref={dialogRef} className="opportunity-dialog compact-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}><form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
    <div className="dialog-heading"><div><span className="eyebrow">DATOS MAESTROS</span><h2>Nuevo ejercicio</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}><Icon name="close" /></button></div>
    <div className="form-grid">
      <FormField form={fieldErrors} field="year" label="Año" required className="wide"><input type="number" required min="2000" max="2100" step="1" value={year} onChange={(event) => { if (event.target.value.trim()) fieldErrors.clear('year'); setYear(event.target.value); }} {...fieldErrors.fieldProps('year')} /></FormField>
      {previous !== null
        ? <label className="form-field wide checkbox-field"><span><input type="checkbox" checked={copyPrevious} onChange={(event) => setCopyPrevious(event.target.checked)} /> Copiar servicios del ejercicio anterior ({previous})</span><span className="field-hint">Se copian los servicios activos como registros nuevos del ejercicio.</span></label>
        : <span className="field-hint wide">No hay un ejercicio anterior del que copiar servicios.</span>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancelar</button><button className="button button-primary" type="submit" disabled={saving}>Crear ejercicio</button></div>
  </form></ResizableDialog>;
}

function MasterDialog({ kind, record, people, lobs, onClose, onSave, onSaved }) {
  const readOnly = !useModuleAccess('masterData').canEdit;
  const labels = {
    clients: ['Nuevo cliente', 'Cliente', ['name', 'Nombre', 'sector', 'Sector']],
    towers: ['Nueva tower', 'Tower', ['name', 'Nombre']],
    services: ['Nuevo servicio', 'Servicio', ['name', 'Nombre', 'description', 'Descripción']],
    lobs: ['Nueva LoB', 'LoB', ['name', 'Nombre', 'description', 'Descripción']],
    people: ['Nuevo responsable', 'Responsable', ['name', 'Nombre', 'email', 'Correo electrónico']],
  }[kind];
  const [values, setValues] = useState({ name: record.name || '', sector: record.sector || '', email: record.email || '', description: record.description || '', responsibleId: record.responsibleId || '', lobId: record.lobId || '', active: record.active ?? true, ...(kind === 'services' && record.year ? { year: record.year } : {}), ...(kind === 'services' ? { links: toWorkspaceLinkForm(record.links) } : {}) });
  const [error, setError] = useState('');
  const fieldErrors = useFieldErrors();
  const dialogRef = useRef(null);
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  const setValue = (field, value) => {
    const required = field === 'name' || (kind === 'towers' && field === 'responsibleId');
    if (!required || String(value ?? '').trim() !== '') fieldErrors.clear(field);
    setValues((current) => ({ ...current, [field]: value }));
  };
  const submit = async (event) => {
    event.preventDefault(); setError('');
    if (fieldErrors.show(validateMasterForm(kind, values))) return;
    try { const payload = { ...values, id: record.id }; if (kind === 'towers') delete payload.active; if (kind === 'services') payload.links = normalizeWorkspaceLinks(values.links); const saved = await onSave(kind, payload); onSaved?.(saved); onClose(); }
    catch (err) {
      const mapped = mapServerFieldError(err, MASTER_FORM_FIELDS);
      if (mapped) fieldErrors.show(mapped);
      else setError(err?.message || 'No se pudo guardar el registro.');
    }
  };
  const fields = [];
  for (let index = 0; index < labels[2].length; index += 2) fields.push([labels[2][index], labels[2][index + 1]]);
  return <ResizableDialog kind="master" ref={dialogRef} className="opportunity-dialog compact-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}><form onSubmit={submit} noValidate ref={fieldErrors.formRef}><div className="dialog-heading"><div><span className="eyebrow">DATOS MAESTROS</span><h2>{record.id ? `Editar ${labels[1].toLowerCase()}` : labels[0]}</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}><Icon name="close" /></button></div>{readOnly && <p className="read-only-note">Solo lectura: tu perfil no permite modificar este registro.</p>}<fieldset className="dialog-fieldset" disabled={readOnly}><div className="form-grid">{fields.map(([field, label]) => <FormField form={fieldErrors} field={field} label={label} required={field === 'name'} className="wide" key={field}><input required={field === 'name'} value={values[field]} onChange={(event) => setValue(field, event.target.value)} {...fieldErrors.fieldProps(field)} />{field === 'description' && <span className="field-hint">Opcional</span>}{field === 'name' && kind === 'services' && values.year && <span className="field-hint">Ejercicio {values.year}</span>}{field === 'email' && <span className="field-hint">Opcional</span>}</FormField>)}{kind === 'towers' && <FormField form={fieldErrors} field="responsibleId" label="Responsable" required className="wide"><select required value={values.responsibleId} onChange={(event) => setValue('responsibleId', event.target.value)} {...fieldErrors.fieldProps('responsibleId')}><option value="">Selecciona un responsable</option>{people.filter((person) => person.active).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></FormField>}{kind === 'towers' && <label className="form-field wide">LoB<select value={values.lobId} onChange={(event) => setValues((current) => ({ ...current, lobId: event.target.value }))}><option value="">Sin LoB</option>{lobs.filter((lob) => lob.active || lob.id === values.lobId).map((lob) => <option key={lob.id} value={lob.id}>{lob.name}</option>)}</select><span className="field-hint">Una tower pertenece a una sola LoB como máximo.</span></label>}{record.id && kind !== 'towers' && <label className="form-field wide">Estado<select value={values.active ? 'active' : 'inactive'} onChange={(event) => setValues((current) => ({ ...current, active: event.target.value === 'active' }))}><option value="active">Activo</option><option value="inactive">Inactivo</option></select></label>}</div>{kind === 'services' && <WorkspaceLinksEditor links={values.links} onChange={(links) => setValues((current) => ({ ...current, links }))} disabled={false} />}</fieldset>{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary" type="submit">Guardar</button>}</div></form></ResizableDialog>;
}

function InitiativeDialog({ record, users = [], clients, services, lobs = [], towers = [], currentServiceYear, onQuickCreate, onClose, onSave, onCreateOpportunity: createOpportunityHandler, onUnlinkOpportunity: unlinkOpportunityHandler, currentUserId = '', focusComments = false, onNextActionDateSynced }) {
  const readOnly = !useModuleAccess('initiatives').canEdit;
  // Creating or unlinking opportunities modifies both records, so it needs both edit permissions.
  const opportunityAccess = useModuleAccess('opportunities');
  const canLinkOpportunities = !readOnly && opportunityAccess.canEdit;
  const onCreateOpportunity = canLinkOpportunities ? createOpportunityHandler : null;
  const onUnlinkOpportunity = canLinkOpportunities ? unlinkOpportunityHandler : null;
  const dialogRef = useRef(null);
  const [nextActionDerived, setNextActionDerived] = useState(false);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [form, setForm] = useState({
    id: record.id || '',
    title: record.title || '',
    category: record.category || 'Prospección externa',
    clientId: record.clientId || '',
    priority: record.priority || 'Media',
    stage: mapInitiativeStage(record.stage),
    operationalStatus: record.operationalStatus || 'active',
    deliveryType: record.deliveryType || '',
    nextActionDate: record.nextActionDate || '',
    description: record.description || '',
    assignedUserId: record.assignedUserId || '',
    lobIds: (record.lobs || []).map((item) => item.id),
    towerIds: (record.towers || []).map((item) => item.id),
    serviceIds: (record.services || []).map((item) => item.id),
    links: toWorkspaceLinkForm(record.links),
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [unlinkingOpportunityId, setUnlinkingOpportunityId] = useState('');
  const fieldErrors = useFieldErrors();
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  const update = (field, value) => {
    if (field !== 'title' || String(value ?? '').trim() !== '') fieldErrors.clear(field);
    setForm((current) => ({ ...current, [field]: value }));
  };
  const generatedOpportunities = record.opportunities || [];
  // Same validation and payload for "Guardar" and for "Crear oportunidad" (which saves first).
  const persist = async (handler, fallbackMessage) => {
    if (saving) return;
    setError('');
    if (fieldErrors.show(validateInitiativeForm(form))) return;
    setSaving(true);
    try {
      await handler({
        ...form,
        id: record.id || '',
        title: form.title.trim(),
        links: normalizeWorkspaceLinks(form.links),
      });
    } catch (err) {
      const mapped = mapServerFieldError(err, INITIATIVE_FORM_FIELDS);
      if (mapped) fieldErrors.show(mapped);
      else setError(err?.message || fallbackMessage);
    } finally {
      setSaving(false);
    }
  };
  const save = (event) => {
    event.preventDefault();
    return persist(onSave, 'No se pudo guardar la iniciativa.');
  };
  const createOpportunity = () => {
    if (!onCreateOpportunity) return undefined;
    return persist(onCreateOpportunity, 'No se pudo guardar la iniciativa antes de crear la oportunidad.');
  };
  const unlinkOpportunity = async (item) => {
    if (!onUnlinkOpportunity || !window.confirm(`¿Desvincular la oportunidad «${item.title}» de esta iniciativa? La oportunidad se conservará con sus datos.`)) return;
    setError('');
    setUnlinkingOpportunityId(item.id);
    try {
      await onUnlinkOpportunity(record, item);
      setHistoryRefresh((value) => value + 1);
    } catch (err) {
      setError(err?.message || 'No se pudo desvincular la oportunidad.');
    } finally {
      setUnlinkingOpportunityId('');
    }
  };
  return <ResizableDialog kind="initiative" ref={dialogRef} className="opportunity-dialog stage-dialog" aria-labelledby="initiative-dialog-title" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <form onSubmit={save} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">CRM QE · INICIATIVA</span><h2 id="initiative-dialog-title">{record.id ? 'Editar iniciativa' : 'Nueva iniciativa'}</h2><p>Registro independiente de las oportunidades, con su propio ciclo de vida.</p></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose} disabled={saving}><Icon name="close" /></button></div>
      <StageProgress stages={initiativeStages} selectedStage={form.stage} />
      <fieldset className="dialog-fieldset" disabled={readOnly}>
      <div className="form-grid">
        <FormField form={fieldErrors} field="title" label="Nombre de la iniciativa" required className="wide"><input autoFocus required value={form.title} onChange={(event) => update('title', event.target.value)} disabled={saving} {...fieldErrors.fieldProps('title')} /></FormField>
        {readOnly && <p className="read-only-note wide">Solo lectura: tu perfil no permite modificar este registro.</p>}
         <label className="form-field">Categoría<select value={form.category} onChange={(event) => update('category', event.target.value)} disabled={saving}>{initiativeCategories.map((category) => <option key={category} value={category}>{initiativeCategoryLabel(category)}</option>)}</select></label>
        <label className="form-field">Cliente<select value={form.clientId} onChange={(event) => update('clientId', event.target.value)} disabled={saving}><option value="">Sin cliente</option>{clients.filter((x) => x.active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><button type="button" className="inline-link" onClick={() => onQuickCreate('clients', (id) => update('clientId', id))} disabled={saving}>+ Crear cliente</button></label>
         <label className="form-field">Prioridad<select value={form.priority} onChange={(event) => update('priority', event.target.value)} disabled={saving}>{initiativePriorities.map((priority) => <option key={priority} value={priority}>{priority}</option>)}</select></label>
         <label className="form-field">Tipo de Delivery<select value={form.deliveryType} onChange={(event) => update('deliveryType', event.target.value)} disabled={saving}><option value="">Sin definir</option>{DELIVERY_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
        <label className="form-field">Etapa<select value={form.stage} onChange={(event) => update('stage', event.target.value)} disabled={saving}>{initiativeStages.map((stage) => <option key={stage.id} value={stage.id}>{stage.label}</option>)}</select></label>
        <label className="form-field">Estado operativo<select value={form.operationalStatus} onChange={(event) => update('operationalStatus', event.target.value)} disabled={saving}>{initiativeStatuses.map((status) => <option key={status.id} value={status.id}>{status.label}</option>)}</select><span className="field-hint">Pausada y Descartada son estados alternativos, no columnas del tablero.</span></label>
        <label className="form-field">Fecha de la próxima acción<input type="date" value={form.nextActionDate} onChange={(event) => update('nextActionDate', event.target.value)} disabled={saving || nextActionDerived} />{nextActionDerived && <span className="field-hint">{NEXT_ACTION_DERIVED_HINT}</span>}</label>
        <AssigneeField value={form.assignedUserId} users={users} onChange={(value) => update('assignedUserId', value)} disabled={saving} />
        <label className="form-field wide">Descripción<textarea rows="3" value={form.description} onChange={(event) => update('description', event.target.value)} placeholder="Contexto y objetivo de la iniciativa" maxLength="2000" disabled={saving} /></label>
      </div>
      <MultiSelect legend="LoB" hint="Opcional. Las LoB se asignan de forma manual." options={lobs} selected={form.lobIds} onChange={(ids) => update('lobIds', ids)} disabled={saving} />
      <MultiSelect legend="Towers" hint="Opcional. Una iniciativa puede cubrir varias towers." options={towers} selected={form.towerIds} onChange={(ids) => update('towerIds', ids)} disabled={saving} />
      <MultiSelect legend="Servicios" hint={`Solo se asignan servicios activos del ejercicio ${currentServiceYear}. Los vínculos de otros ejercicios o inactivos se conservan y se pueden quitar.`} options={buildServiceOptions(services, form.serviceIds, currentServiceYear)} selected={form.serviceIds} onChange={(ids) => update('serviceIds', ids)} disabled={saving} />
      <WorkspaceLinksEditor links={form.links} onChange={(links) => update('links', links)} disabled={saving} />
      </fieldset>
      {record.id && <section className="generated-opportunities">
        <div className="generated-opportunities-heading"><h3>Oportunidades generadas ({generatedOpportunities.length})</h3>{onCreateOpportunity && <button type="button" className="button button-secondary" onClick={createOpportunity} disabled={saving}>Crear oportunidad</button>}</div>
        {onCreateOpportunity && <p className="field-hint">«Crear oportunidad» guarda antes los cambios de la iniciativa. La iniciativa pasará a Completada cuando se guarde la oportunidad; si cancelas, seguirá en su etapa actual.</p>}
        {generatedOpportunities.length === 0
          ? <p className="field-hint">Todavía no hay oportunidades vinculadas a esta iniciativa.</p>
          : <ul className="generated-opportunity-list">{generatedOpportunities.map((item) => <li key={item.id} className={item.archived ? 'archived' : undefined}><span><strong>{item.id} · {item.title}</strong><small>{[stages.find((stage) => stage.id === item.stage)?.label || item.stage, item.owner || 'Sin responsable', item.resolutionDate ? `Resolución ${item.resolutionDate}` : 'Sin fecha de resolución', item.outcome, item.archived ? 'Archivada' : ''].filter(Boolean).join(' · ')}</small></span><b>{item.amount}</b>{onUnlinkOpportunity && <button type="button" className="button button-secondary" onClick={() => unlinkOpportunity(item)} disabled={saving || Boolean(unlinkingOpportunityId)} aria-label={`Desvincular ${item.title} de la iniciativa`}>{unlinkingOpportunityId === item.id ? 'Desvinculando…' : 'Desvincular'}</button>}</li>)}</ul>}
      </section>}
       {record.id && <RecordActions type="initiatives" id={record.id} onScheduledChange={setNextActionDerived} onMutation={() => setHistoryRefresh((value) => value + 1)} onNextActionDateChange={(date) => { update('nextActionDate', date); onNextActionDateSynced?.(record.id, date); }} />}
       <RecordComments kind="initiatives" id={record.id || ''} users={users} currentUserId={currentUserId} focus={focusComments} onMutation={() => setHistoryRefresh((value) => value + 1)} />
       {record.id && <InitiativeHistory id={record.id} refreshKey={historyRefresh} />}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Guardando…' : 'Guardar iniciativa'}</button>}</div>
    </form>
  </ResizableDialog>;
}

function AgreementPanel({ title, subtitle, onCreate, agreements, query = '', onQueryChange, filters = null, clients, people, onEdit, onDelete }) {
  const access = useModuleAccess('agreements');
  const [detail, setDetail] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const records = filterAgreements(agreements, query, clients, people).filter((item) => {
    const derivedStatus = agreementDisplayStatus(item);
    if (statusFilter === 'current' && derivedStatus !== 'Vigente') return false;
    if (statusFilter === 'expired' && derivedStatus !== 'Vencido') return false;
    if (statusFilter === 'inactive' && derivedStatus !== 'Inactivo') return false;
    if (!filters) return true;
    if (item.archivedAt) return false;
    if (filters.status && (item.status || 'active') !== filters.status) return false;
    if (Array.isArray(filters.recordIds) && !filters.recordIds.includes(item.id)) return false;
    const endDate = String(item.endDate || '').slice(0, 10);
    if (filters.expired && (!endDate || endDate >= filters.today)) return false;
    if (filters.endingSoon && (!endDate || endDate < filters.today || endDate > filters.horizonEnd)) return false;
    if (filters.clientId && item.clientId !== filters.clientId) return false;
    if (filters.clientName && (clients.find((client) => client.id === item.clientId)?.name || item.clientName || 'Sin cliente') !== filters.clientName) return false;
    return true;
  });
  const emptyMessage = query.trim() || statusFilter !== 'all' || filters ? 'No hay acuerdos marco que coincidan con los filtros.' : 'Todavía no hay acuerdos marco.';
  return <><PageHeader title={title} subtitle={subtitle} countLabel={`${records.length} ${records.length === 1 ? 'acuerdo' : 'acuerdos'}`} actions={access.canEdit && <button className="button button-primary" onClick={onCreate}><Icon name="plus" size={17} /> Nuevo acuerdo</button>} />
     <div className="record-filters-toolbar"><SearchBox value={query} onChange={onQueryChange} label="Buscar acuerdos marco" placeholder="Buscar acuerdos…" /><label className="filter-select"><span className="sr-only">Filtrar por estado</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">Todos los estados</option><option value="current">Vigentes</option><option value="expired">Vencidos</option><option value="inactive">Inactivos</option></select></label></div>
    <section className="secondary-panel"><div className="table-wrap"><DataTable tableId="agreements" className="data-table secondary-table agreements-table" rows={records} columns={[
    { id: 'id', label: 'ID', value: (item) => item.id, render: (item) => item.id.slice(0, 8) },
    { id: 'title', label: 'Acuerdo', value: (item) => item.title, render: (item) => <strong className="table-object-title">{item.title}</strong> },
    { id: 'registryId', label: 'ID registro', value: (item) => item.registryId },
    { id: 'client', label: 'Cliente', value: (item) => clients.find((x) => x.id === item.clientId)?.name },
    { id: 'amount', label: 'Importe', type: 'amount', value: (item) => Number(item.amount) || 0, render: (item) => formatCurrency(item.amount) },
    { id: 'endDate', label: 'Fin de vigencia', type: 'date', value: (item) => item.endDate, render: (item) => <DateWithExpiry date={item.endDate} expiryDate={agreementExpiryDate(item)} /> },
    { id: 'deliveryType', label: 'Tipo de Delivery', value: (item) => item.deliveryType },
    { id: 'nextActionDate', label: 'Fecha próxima acción', type: 'date', value: (item) => item.nextActionDate, render: (item) => <NextActionDate record={item} recordType="agreement" /> },
    { id: 'owner', label: 'Responsable', value: (item) => people.find((x) => x.id === item.ownerId)?.name },
    { id: 'assignedUserName', label: 'Asignado a', value: (item) => item.assignedUserName },
    { id: 'links', label: 'Enlaces', value: (item) => (item.links || []).map((link) => link.title).join(', '), render: (item) => <WorkspaceLinkList links={item.links} /> },
     { id: 'status', label: 'Estado', value: (item) => agreementDisplayStatus(item), render: (item) => { const status = agreementDisplayStatus(item); return <span className={`status-pill ${status === 'Vigente' ? 'green' : status === 'Vencido' ? 'red' : 'violet'}`}>{status}</span>; } },
  ]} onRowClick={onEdit} rowAriaLabel={(item) => `Editar ${item.title}`} actions={{ label: 'Acciones', className: 'master-actions', render: (item) => <><button className="button button-secondary" onClick={() => setDetail(item)}>Detalles</button><button className="button button-secondary" onClick={() => onEdit(item)}>{access.canEdit ? 'Editar' : 'Ver'}</button>{access.canDelete && <button className="button button-secondary button-danger" onClick={() => onDelete(item)}>Eliminar</button>}</> }} />{records.length === 0 && <p className="empty-state">{emptyMessage}</p>}</div></section>{detail && <AgreementDetailsDialog agreement={detail} clients={clients} people={people} onClose={() => setDetail(null)} />}</>;
}

/** Read-only detail of a framework agreement, opened from its "Detalles" row action. */
function AgreementDetailsDialog({ agreement, clients = [], people = [], onClose }) {
  const clientName = clients.find((x) => x.id === agreement.clientId)?.name;
  const ownerName = people.find((x) => x.id === agreement.ownerId)?.name;
  return <DetailsDialog eyebrow="DATOS COMERCIALES" title={agreement.title} onClose={onClose} rows={[
    { label: 'ID', value: agreement.id },
    { label: 'ID registro', value: agreement.registryId },
    { label: 'Cliente', value: clientName },
    { label: 'Importe', value: formatCurrency(agreement.amount) },
    { label: 'Fin de vigencia', value: agreement.endDate ? <DateWithExpiry date={agreement.endDate} expiryDate={agreementExpiryDate(agreement)} /> : '' },
    { label: 'Tipo de Delivery', value: agreement.deliveryType },
    { label: 'Fecha próxima acción', value: agreement.nextActionDate ? <NextActionDate record={agreement} recordType="agreement" /> : '' },
    { label: 'Responsable', value: ownerName },
    { label: 'Asignado a', value: agreement.assignedUserName || agreement.assignedUserId },
    { label: 'Estado', value: <span className={`status-pill ${agreementDisplayStatus(agreement) === 'Vigente' ? 'green' : agreementDisplayStatus(agreement) === 'Vencido' ? 'red' : 'violet'}`}>{agreementDisplayStatus(agreement)}</span> },
    { label: 'Notas', value: agreement.notes },
    { label: 'Enlaces', value: <WorkspaceLinkList links={agreement.links} /> },
    { label: 'Creado', value: formatDateTime(agreement.createdAt) },
    { label: 'Actualizado', value: formatDateTime(agreement.updatedAt) },
  ]} />;
}

function AgreementDialog({ agreement = {}, users = [], clients, people, onQuickCreate, onClose, onSave, currentUserId = '', focusComments = false, onNextActionDateSynced, onHistoryChange, historyRefresh = 0 }) {
  const readOnly = !useModuleAccess('agreements').canEdit;
  const isEditing = Boolean(agreement.id);
  const [nextActionDerived, setNextActionDerived] = useState(false);
  const [form, setForm] = useState({ title: agreement.title || '', registryId: agreement.registryId || '', clientId: agreement.clientId || '', ownerId: agreement.ownerId || '', endDate: agreement.endDate || '', nextActionDate: agreement.nextActionDate || '', notes: agreement.notes || '', assignedUserId: agreement.assignedUserId || '', deliveryType: agreement.deliveryType || '', links: toWorkspaceLinkForm(agreement.links) });
  const [amountText, setAmountText] = useState(() => (agreement.amount ? formatAmountInput(String(agreement.amount).replace('.', ',')) : ''));
  const [error, setError] = useState('');
  const fieldErrors = useFieldErrors();
  const dialogRef = useRef(null);
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  const submit = async (event) => {
    event.preventDefault(); setError('');
    if (fieldErrors.show(validateAgreementForm(form))) return;
    try { await onSave({ ...form, ...(isEditing ? { id: agreement.id } : {}), registryId: form.registryId.trim(), links: normalizeWorkspaceLinks(form.links), amount: parseAmount(amountText) }); }
    catch (err) {
      const mapped = mapServerFieldError(err, AGREEMENT_FORM_FIELDS);
      if (mapped) fieldErrors.show(mapped);
      else setError(err?.message || 'No se pudo guardar el acuerdo.');
    }
  };
  return <ResizableDialog kind="agreement" ref={dialogRef} className="opportunity-dialog compact-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}><form onSubmit={submit} noValidate ref={fieldErrors.formRef}><div className="dialog-heading"><div><span className="eyebrow">DATOS COMERCIALES</span><h2>{isEditing ? 'Editar acuerdo marco' : 'Nuevo acuerdo marco'}</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}><Icon name="close" /></button></div>{readOnly && <p className="read-only-note">Solo lectura: tu perfil no permite modificar este registro.</p>}<fieldset className="dialog-fieldset" disabled={readOnly}><div className="form-grid"><FormField form={fieldErrors} field="title" label="Nombre del acuerdo" required className="wide"><input required value={form.title} onChange={(event) => { if (event.target.value.trim()) fieldErrors.clear('title'); setForm({ ...form, title: event.target.value }); }} {...fieldErrors.fieldProps('title')} /></FormField><label className="form-field wide">ID registro<input value={form.registryId} onChange={(event) => setForm({ ...form, registryId: event.target.value })} placeholder="Portal del cliente, pliego o ERP" maxLength="120" /><span className="field-hint">Opcional. Referencia externa del registro.</span></label><label className="form-field">Cliente<select value={form.clientId} onChange={(event) => setForm({ ...form, clientId: event.target.value })}><option value="">Sin cliente</option>{clients.filter((x) => x.active || x.id === form.clientId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><button type="button" className="inline-link" onClick={() => onQuickCreate('clients', (id) => setForm((current) => ({ ...current, clientId: id })))}>+ Crear cliente</button></label><label className="form-field">Responsable<select value={form.ownerId} onChange={(event) => setForm({ ...form, ownerId: event.target.value })}><option value="">Sin responsable</option>{people.filter((x) => x.active || x.id === form.ownerId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><button type="button" className="inline-link" onClick={() => onQuickCreate('people', (id) => setForm((current) => ({ ...current, ownerId: id })))}>+ Crear responsable</button></label><AssigneeField value={form.assignedUserId} users={users} onChange={(value) => setForm((current) => ({ ...current, assignedUserId: value }))} /><FormField form={fieldErrors} field="amount" label="Importe"><span className="amount-field"><input value={amountText} onChange={(event) => { fieldErrors.clear('amount'); setAmountText(formatAmountInput(event.target.value)); }} onBlur={() => setAmountText(formatAmountInput(amountText.replace(/,+$/, '')))} inputMode="decimal" autoComplete="off" placeholder="0,00" {...fieldErrors.fieldProps('amount')} /><span className="amount-suffix" aria-hidden="true">{AMOUNT_CURRENCY}</span></span><span className="field-hint">Déjalo vacío o en 0 si no aplica.</span></FormField><label className="form-field">Fin de vigencia<input type="date" value={form.endDate} onChange={(event) => setForm({ ...form, endDate: event.target.value })} /></label><FormField form={fieldErrors} field="nextActionDate" label="Fecha próxima acción"><input type="date" value={form.nextActionDate} onChange={(event) => { fieldErrors.clear('nextActionDate'); setForm({ ...form, nextActionDate: event.target.value }); }} disabled={nextActionDerived} {...fieldErrors.fieldProps('nextActionDate')} /><span className="field-hint">{nextActionDerived ? NEXT_ACTION_DERIVED_HINT : 'Opcional. Se calcula sola con las acciones pendientes con fecha.'}</span></FormField><label className="form-field">Tipo de Delivery<select value={form.deliveryType} onChange={(event) => setForm((current) => ({ ...current, deliveryType: event.target.value }))}><option value="">Sin definir</option>{DELIVERY_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></label><label className="form-field wide">Notas<textarea rows="3" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} maxLength="2000" /></label></div><WorkspaceLinksEditor links={form.links} onChange={(links) => setForm((current) => ({ ...current, links }))} disabled={false} /></fieldset>{isEditing && <RecordActions type="agreements" id={agreement.id} onScheduledChange={setNextActionDerived} onMutation={onHistoryChange} onNextActionDateChange={(date) => { setForm((current) => ({ ...current, nextActionDate: date })); onNextActionDateSynced?.(agreement.id, date); }} />}<RecordComments kind="agreements" id={agreement.id || ''} users={users} currentUserId={currentUserId} focus={focusComments} onMutation={onHistoryChange} />{isEditing && <AgreementHistory id={agreement.id} refreshKey={historyRefresh} />}{error && <p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary">{isEditing ? 'Guardar cambios' : 'Crear acuerdo'}</button>}</div></form></ResizableDialog>;
}

const NEXT_ACTION_DERIVED_HINT = 'Se calcula con la acción pendiente con fecha más próxima (las vencidas primero). Edita la fecha en Notas y acciones.';

/**
 * "Notas y acciones" of a record (`type` is 'opportunities', 'initiatives' or 'agreements').
 * Actions may carry an optional due date ("Fecha"); the server derives the record's "Fecha próxima
 * acción" from the pending dated actions and reports it through `onNextActionDateChange`.
 */
function InitiativeHistory({ id, refreshKey = 0 }) {
  const [events, setEvents] = useState([]);
  useEffect(() => { listInitiativeEvents(id).then(({ events: rows }) => setEvents(rows || [])).catch(() => setEvents([])); }, [id, refreshKey]);
  const labels = { created: 'Creó la iniciativa', updated: 'Actualizó la iniciativa', deleted: 'Eliminó la iniciativa', opportunity_unlinked: 'Desvinculó una oportunidad', action_added: 'Añadió una acción o nota', action_created: 'Añadió una acción', action_updated: 'Editó una acción', action_deleted: 'Eliminó una acción', action_completed: 'Completó una acción', action_reopened: 'Reabrió una acción', action_due_date_changed: 'Cambió la fecha de una acción', action_milestone_linked: 'Vinculó una acción a un hito', action_milestone_unlinked: 'Desvinculó una acción de un hito', note_created: 'Añadió una nota', note_updated: 'Editó una nota', note_deleted: 'Eliminó una nota', action_comment_added: 'Comentó una acción', comment_created: 'Añadió un comentario', comment_updated: 'Editó un comentario', comment_deleted: 'Eliminó un comentario', converted: 'Creó una oportunidad y completó la iniciativa' };
  return <section className="record-actions" aria-labelledby="initiative-history-title"><h3 id="initiative-history-title">Historial</h3>{events.length === 0 ? <p className="empty-actions">Todavía no hay cambios registrados.</p> : <div className="history-scroll" tabIndex={0} role="region" aria-label="Historial de la iniciativa"><ul className="action-list">{events.map((event) => <li key={event.id}><span><strong>{labels[event.action] || event.action}{event.action === 'updated' && Array.isArray(event.detail?.fields) && event.detail.fields.length > 0 ? `: ${event.detail.fields.map(fieldLabel).join(', ')}` : ''}</strong><small>{event.userName} · {new Date(event.createdAt).toLocaleString('es-ES')}</small></span></li>)}</ul></div>}</section>;
}

function AgreementHistory({ id, refreshKey = 0 }) {
  const [events, setEvents] = useState([]);
  useEffect(() => { listAgreementEvents(id).then(({ events: rows }) => setEvents(rows || [])).catch(() => setEvents([])); }, [id, refreshKey]);
  const labels = {
    created: 'Creó el acuerdo marco', updated: 'Actualizó el acuerdo marco', deleted: 'Eliminó el acuerdo marco',
    action_created: 'Añadió una acción', action_updated: 'Editó una acción', action_milestone_linked: 'Vinculó una acción a un hito', action_milestone_unlinked: 'Desvinculó una acción de un hito', action_completed: 'Completó una acción',
    action_reopened: 'Reabrió una acción', action_deleted: 'Eliminó una acción', note_created: 'Añadió una nota',
    note_updated: 'Editó una nota', note_deleted: 'Eliminó una nota', comment_created: 'Añadió un comentario',
    comment_updated: 'Editó un comentario', comment_deleted: 'Eliminó un comentario', action_comment_added: 'Comentó una acción',
  };
  return <section className="record-actions" aria-label="Historial del acuerdo marco"><h3>Historial</h3>{events.length === 0 ? <p className="empty-actions">Todavía no hay cambios registrados.</p> : <div className="history-scroll" tabIndex={0} role="region" aria-label="Historial del acuerdo marco"><ul className="action-list">{events.map((event) => <li key={event.id}><span><strong>{labels[event.action] || event.action}{event.action === 'updated' && event.detail?.fields?.length ? `: ${event.detail.fields.map(fieldLabel).join(', ')}` : ''}</strong><small>{event.userName} · {new Date(event.createdAt).toLocaleString('es-ES')}</small></span></li>)}</ul></div>}</section>;
}

export default App;
