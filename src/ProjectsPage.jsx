import { useCallback, useEffect, useState } from 'react';
import { listAllMilestones, listOperationRecords } from './api.js';
import { PROJECT_TABS } from './navigation.js';
import {
  AUTOMATION_STATES, DEFAULT_DELIVERY_PROJECT_STATUS, DELIVERY_PROJECT_FORM_FIELDS, DELIVERY_PROJECT_STATUSES, DELIVERY_TARGETS, DELIVERY_TYPES, NAQ_LEVELS, PROJECT_FORM_FIELDS, PROJECT_PHASES,
  PROJECT_STATUSES, PROJECT_TYPES, QA_SERVICE_TYPES, RISK_LEVELS, TESTING_SCOPE_DEFAULTS, deliveryProjectOpportunityLabel, filterRecords, mergeOptions, projectOptionLabel, safeExternalUrl, validateDeliveryProjectForm, validateProjectForm,
} from './people.js';
import { loadProjectTab, saveProjectTab } from './preferences.js';
import { normalizeWorkspaceLinks, toWorkspaceLinkForm } from './workspaceLinks.js';
import { WorkspaceLinkList } from './WorkspaceLinks.jsx';
import { DetailsDialog, NextActionDate, PageHeader, RecordDialog, RecordPanel, TabStrip, formatDateTime, useCollection, useRecordActions } from './OperationsUi.jsx';
import RecordActions from './RecordActions.jsx';
import RecordComments from './RecordComments.jsx';
import { deriveNextMilestone } from './recordActions.js';
import { buildServiceOptions } from './serviceYears.js';
import { formatAmountInput, formatOptionalCurrency } from './money.js';
import { useModuleAccess } from './PermissionsContext.jsx';

const EYEBROW = 'PROYECTOS';

/** Select fields of the NAQ portfolio with the SharePoint form options, in table/dialog order. */
const CHOICE_FIELDS = [
  ['qaServiceType', 'Tipo de servicio QA', QA_SERVICE_TYPES],
  ['phase', 'Fase', PROJECT_PHASES],
  ['riskLevel', 'Nivel de riesgo', RISK_LEVELS],
  ['automation', 'Automatización', AUTOMATION_STATES],
  ['status', 'Estado', PROJECT_STATUSES],
];

function ProjectLink({ url, text }) {
  const href = safeExternalUrl(url);
  if (!href) return url ? <span title="Enlace no válido">{url}</span> : '—';
  return <a href={href} target="_blank" rel="noopener noreferrer">{text || 'Abrir proyecto'}<span className="sr-only"> (se abre en una pestaña nueva)</span></a>;
}

const scopeText = (row) => (row.testingScope || []).map(projectOptionLabel).join(', ');

/** "Proyectos": the NAQ application portfolio and the delivery projects, in two tabs. */
export default function ProjectsPage({ title, subtitle, clients = [], towers = [], services = [], opportunities = [], currentServiceYear, users = [], currentUserId = '', projectNavigation = null, onTabChange, onNotice, onUnauthorized, onMilestoneMutation }) {
  const [tab, setTab] = useState(() => loadProjectTab());
  const [panelMeta, setPanelMeta] = useState({ countLabel: '0 aplicaciones', createLabel: 'Nueva aplicación', onCreate: null });
  const onPanelMeta = useCallback((meta) => setPanelMeta(meta), []);
  const selectTab = (id) => { setTab(id); setPanelMeta({ countLabel: id === 'naqPortfolio' ? '0 aplicaciones' : '0 proyectos', createLabel: id === 'naqPortfolio' ? 'Nueva aplicación' : 'Nuevo proyecto', onCreate: null }); saveProjectTab(id); onTabChange?.(id); };
  useEffect(() => {
    if (!projectNavigation?.tab) return;
    setTab(projectNavigation.tab);
    saveProjectTab(projectNavigation.tab);
  }, [projectNavigation]);
  return <>
    <PageHeader title={title} subtitle={subtitle} countLabel={panelMeta.countLabel} actions={panelMeta.onCreate && <button type="button" className="button button-primary" onClick={panelMeta.onCreate}>+ {panelMeta.createLabel}</button>} />
    <TabStrip tabs={PROJECT_TABS} active={tab} onSelect={selectTab} label="Proyectos">
      {tab === 'naqPortfolio' && <NaqPortfolioPanel onHeaderMeta={onPanelMeta} clients={clients} services={services} currentServiceYear={currentServiceYear} reportFilter={projectNavigation?.filter} onNotice={onNotice} onUnauthorized={onUnauthorized} />}
      {tab === 'deliveryProjects' && <DeliveryProjectsPanel onHeaderMeta={onPanelMeta} clients={clients} towers={towers} services={services} opportunities={opportunities} currentServiceYear={currentServiceYear} users={users} currentUserId={currentUserId} reportFilter={projectNavigation?.filter} onNotice={onNotice} onUnauthorized={onUnauthorized} onMilestoneMutation={onMilestoneMutation} />}
    </TabStrip>
  </>;
}

/** Client names offered by the NAQ dialog: active clients plus the stored value (even if it is not a client). */
function clientNameOptions(clients, current) {
  return mergeOptions(clients.filter((client) => client.active !== false).map((client) => client.name), [current]);
}

function NaqPortfolioPanel({ onHeaderMeta, clients, services = [], currentServiceYear, reportFilter = null, onNotice, onUnauthorized }) {
  const access = useModuleAccess();
  const collection = useCollection(() => listOperationRecords('projects'), { onUnauthorized });
  const talents = useCollection(() => listOperationRecords('talents'), { onUnauthorized });
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(null);
  const actions = useRecordActions('projects', { reload: collection.reload, onNotice, describe: (row) => row.applicationName, noun: 'la aplicación', eyebrow: EYEBROW });
  const records = collection.records;
  const editing = actions.editing;
  const rows = filterRecords(records, query, ['code', 'applicationName', 'client', 'naq', 'projectType', 'deliveryTarget', 'testingScope', 'qaServiceType', 'phase', 'riskLevel', 'automation', 'status', 'qaOwner', 'comments'])
    .filter((row) => !reportFilter?.projectType || (reportFilter.projectType === 'none' ? !row.projectType : row.projectType === reportFilter.projectType))
    .filter((row) => !reportFilter?.naq || (reportFilter.naq === 'none' ? !row.naq : row.naq === reportFilter.naq))
    .filter((row) => !reportFilter?.deliveryTarget || (reportFilter.deliveryTarget === 'none' ? !row.deliveryTarget : row.deliveryTarget === reportFilter.deliveryTarget));
  useEffect(() => onHeaderMeta({ countLabel: `${rows.length} ${rows.length === 1 ? 'aplicación' : 'aplicaciones'}`, createLabel: 'Nueva aplicación', onCreate: access.canEdit ? () => actions.setEditing({}) : null }), [rows.length, onHeaderMeta, actions.setEditing, access.canEdit]);
  // The QA owner is a person: talents plus any name already stored.
  const ownerOptions = mergeOptions(talents.records.map((talent) => talent.name), records.map((record) => record.qaOwner));
  const textColumn = (id, label) => ({ id, label, value: (row) => row[id] });
  const titleColumn = (id, label) => ({ id, label, value: (row) => row[id], render: (row) => row[id] ? <strong className="table-object-title">{row[id]}</strong> : '—' });
  const dateColumn = (id, label) => ({ id, label, type: 'date', value: (row) => row[id] });

  return <>
    <RecordPanel title="Asignar NAQ" description="Cartera de aplicaciones con servicio QA. Pulsa una fila para editar su ficha." tableId="projects-portfolio"
      columns={[
        textColumn('code', 'ID'), titleColumn('applicationName', 'Aplicación'), textColumn('version', 'Versión'), textColumn('client', 'Cliente'), textColumn('naq', 'NAQ'),
        textColumn('projectType', 'Tipo de proyecto'), { id: 'deliveryTarget', label: 'Objetivo de delivery', value: (row) => row.deliveryTarget, render: (row) => projectOptionLabel(row.deliveryTarget) },
        { id: 'serviceNames', label: 'Servicios', value: (row) => (row.serviceNames || []).join(', ') },
        { id: 'testingScope', label: 'Alcance de pruebas', sortable: false, value: scopeText, render: (row) => (row.testingScope?.length ? <span className="ops-chips">{row.testingScope.map((item) => <span key={item} className="status-pill ops-chip">{item}</span>)}</span> : '—') },
        ...CHOICE_FIELDS.map(([id, label]) => ({ id, label, value: (row) => row[id], render: (row) => projectOptionLabel(row[id]) })),
        { id: 'projectUrl', label: 'URL del proyecto', value: (row) => row.projectUrlText || row.projectUrl, render: (row) => <ProjectLink url={row.projectUrl} text={row.projectUrlText} /> },
        textColumn('qaOwner', 'Responsable QA'),
        dateColumn('qaEntryDate', 'Fecha de entrada QA'),
        dateColumn('targetReleaseDate', 'Fecha objetivo de release'),
        { id: 'comments', label: 'Comentarios', value: (row) => row.comments, cellClassName: 'ops-wrap' },
        dateColumn('createdDate', 'Fecha de creación'),
        textColumn('attachments', 'Adjuntos'),
      ]}
      rows={rows} totalCount={records.length} query={query} onQueryChange={setQuery} searchLabel="Buscar en el portfolio NAQ"
      createLabel="Nueva aplicación" onCreate={() => actions.setEditing({})} showCount={false} showCreate={false} onEdit={actions.setEditing} onDelete={actions.remove} onDetails={setDetail}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar NAQ de ${row.applicationName}`}
      emptyMessage="Todavía no hay aplicaciones en el portfolio." loading={collection.loading} error={collection.error} onRetry={collection.reload} />
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar NAQ' : 'Nuevo NAQ'}
      fields={[
        { id: 'applicationName', label: 'Aplicación', required: true, wide: true },
        { id: 'code', label: 'ID' },
        { id: 'version', label: 'Versión' },
        { id: 'client', label: 'Cliente', type: 'select', placeholder: 'Sin cliente', options: clientNameOptions(clients, editing.client), hint: 'Clientes de Datos Maestros.' },
        { id: 'naq', label: 'NAQ', type: 'select', placeholder: 'Sin NAQ', options: mergeOptions(NAQ_LEVELS, [editing.naq]) },
        { id: 'projectType', label: 'Tipo de proyecto', type: 'select', placeholder: 'Sin tipo', options: mergeOptions(PROJECT_TYPES, [editing.projectType]), hint: 'Tipologías del modelo de Quality Gates.' },
        { id: 'deliveryTarget', label: 'Objetivo de delivery', type: 'select', placeholder: 'Sin definir', options: mergeOptions(DELIVERY_TARGETS, [editing.deliveryTarget]) },
        { id: 'serviceIds', label: 'Servicios', type: 'multiselect', options: (values) => buildServiceOptions(services, values.serviceIds || [], currentServiceYear), hint: `Se pueden asignar servicios activos del ejercicio ${currentServiceYear}. Los vínculos históricos se conservan y se pueden quitar.` },
        ...CHOICE_FIELDS.map(([id, label, options]) => ({ id, label, type: 'select', placeholder: 'Sin valor', options: mergeOptions(options, [editing[id]]).map((value) => ({ value, label: projectOptionLabel(value) })) })),
        { id: 'testingScope', label: 'Alcance de pruebas', type: 'checklist', options: mergeOptions(TESTING_SCOPE_DEFAULTS, editing.testingScope || []).map((value) => ({ value, label: projectOptionLabel(value) })) },
        { id: 'qaOwner', label: 'Responsable QA', type: 'combo', options: ownerOptions, hint: 'Talento de la sección Personas o nombre/correo.' },
        { id: 'projectUrl', label: 'URL del proyecto', type: 'url', wide: true, hint: 'Solo enlaces http:// o https://.' },
        { id: 'projectUrlText', label: 'Texto del enlace', hint: 'Opcional. Si se deja vacío se muestra «Abrir proyecto».' },
        { id: 'qaEntryDate', label: 'Fecha de entrada QA', type: 'date' },
        { id: 'targetReleaseDate', label: 'Fecha objetivo de release', type: 'date' },
        { id: 'createdDate', label: 'Fecha de creación', type: 'date' },
        { id: 'attachments', label: 'Adjuntos' },
        { id: 'comments', label: 'Comentarios', type: 'textarea', wide: true },
      ]}
      initialValues={Object.fromEntries(PROJECT_FORM_FIELDS.map((field) => [field, field === 'testingScope' || field === 'serviceIds' ? [...(editing[field] || [])] : (editing[field] ?? '')]))}
      validate={validateProjectForm} formFields={PROJECT_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)} />}
    {detail && <DetailsDialog eyebrow={EYEBROW} title={detail.applicationName} onClose={() => setDetail(null)} rows={[
      { label: 'ID', value: detail.code },
      { label: 'Aplicación', value: detail.applicationName },
      { label: 'Versión', value: detail.version },
      { label: 'Cliente', value: detail.client },
      { label: 'NAQ', value: detail.naq },
      { label: 'Tipo de proyecto', value: detail.projectType },
      { label: 'Objetivo de delivery', value: projectOptionLabel(detail.deliveryTarget) },
      { label: 'Servicios', value: (detail.serviceNames || []).join(', ') },
      { label: 'Alcance de pruebas', value: scopeText(detail) },
      ...CHOICE_FIELDS.map(([id, label]) => ({ label, value: projectOptionLabel(detail[id]) })),
      { label: 'URL del proyecto', value: detail.projectUrl ? <ProjectLink url={detail.projectUrl} text={detail.projectUrlText} /> : '' },
      { label: 'Responsable QA', value: detail.qaOwner },
      { label: 'Fecha de entrada QA', value: detail.qaEntryDate },
      { label: 'Fecha objetivo de release', value: detail.targetReleaseDate },
      { label: 'Fecha de creación', value: detail.createdDate },
      { label: 'Adjuntos', value: detail.attachments },
      { label: 'Comentarios', value: detail.comments },
      { label: 'Creado', value: formatDateTime(detail.createdAt) },
      { label: 'Actualizado', value: formatDateTime(detail.updatedAt) },
    ]} />}
    {actions.deleteDialog}
  </>;
}

/** Options of a master list: active records plus the one already selected (even if inactive). */
const masterOptions = (records, selected) => records
  .filter((item) => item.active !== false || item.id === selected)
  .map((item) => ({ value: item.id, label: item.name }));

function DeliveryProjectsPanel({ onHeaderMeta, clients, towers, services = [], opportunities = [], currentServiceYear, users = [], currentUserId = '', reportFilter = null, onNotice, onUnauthorized, onMilestoneMutation }) {
  const access = useModuleAccess();
  const collection = useCollection(() => listOperationRecords('delivery-projects'), { onUnauthorized });
  const talents = useCollection(() => listOperationRecords('talents'), { onUnauthorized });
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState(null);
  const [milestones, setMilestones] = useState([]);
  const actions = useRecordActions('delivery-projects', { reload: collection.reload, onNotice, describe: (row) => row.name, noun: 'el proyecto', eyebrow: EYEBROW });
  const records = collection.records;
  const editing = actions.editing;
  useEffect(() => {
    let cancelled = false;
    listAllMilestones('delivery-projects').then((payload) => { if (!cancelled) setMilestones(Array.isArray(payload?.milestones) ? payload.milestones : []); }).catch(() => {});
    return () => { cancelled = true; };
  }, [collection.records]);
  const milestoneDate = (projectId) => deriveNextMilestone(milestones.filter((item) => item.projectId === projectId)).date;
  useEffect(() => {
    if (!reportFilter?.recordId) {
      actions.setEditing(null);
      return;
    }
    if (collection.loading) return;
    const record = records.find((item) => item.id === reportFilter.recordId);
    if (record) actions.setEditing(record);
  }, [reportFilter?.recordId, collection.loading, records]);
  const rows = filterRecords(records, query, ['name', 'clientName', 'towerName', 'talentName', 'deliveryType', 'status', 'opportunityNumber', 'opportunityTitle', 'description', (row) => (row.links || []).map((link) => link.title)])
    .filter((row) => !reportFilter?.status || (reportFilter.status === 'open' ? row.status !== 'Cerrado' : reportFilter.status === 'none' ? !row.status : row.status === reportFilter.status));
  useEffect(() => onHeaderMeta({ countLabel: `${rows.length} ${rows.length === 1 ? 'proyecto' : 'proyectos'}`, createLabel: 'Nuevo proyecto', onCreate: access.canEdit ? () => actions.setEditing({}) : null }), [rows.length, onHeaderMeta, actions.setEditing, access.canEdit]);
  const textColumn = (id, label) => ({ id, label, value: (row) => row[id] });
  const titleColumn = (id, label) => ({ id, label, value: (row) => row[id], render: (row) => row[id] ? <strong className="table-object-title">{row[id]}</strong> : '—' });
  const dateColumn = (id, label) => ({ id, label, type: 'date', value: (row) => row[id] });
  const projectOpportunityLabel = (row) => deliveryProjectOpportunityLabel({ id: row.opportunityId, number: row.opportunityNumber, title: row.opportunityTitle });
  const projectMoney = formatOptionalCurrency;
  const opportunityChoices = [...opportunities];
  if (editing?.opportunityId && !opportunityChoices.some((item) => item.id === editing.opportunityId)) {
    opportunityChoices.push({ id: editing.opportunityId, number: editing.opportunityNumber, title: editing.opportunityTitle });
  }

  return <>
    <RecordPanel title="Proyectos" description="Proyectos en curso por cliente. Pulsa una fila para editar su ficha. La fecha próxima acción y todos los hitos con fecha aparecen en el Calendario mientras el proyecto no está cerrado." tableId="delivery-projects"
      columns={[
        titleColumn('name', 'Nombre'), textColumn('clientName', 'Cliente'), textColumn('towerName', 'Tower'), textColumn('talentName', 'Responsable'),
        { id: 'deliveryType', label: 'Tipo de delivery', value: (row) => row.deliveryType },
        { id: 'opportunity', label: 'Oportunidad', value: projectOpportunityLabel },
        { id: 'soldAmount', label: 'Importe vendido', value: (row) => row.soldAmount, render: (row) => projectMoney(row.soldAmount) },
        { id: 'actualCost', label: 'Coste real', value: (row) => row.actualCost, render: (row) => projectMoney(row.actualCost) },
        { id: 'status', label: 'Estado', value: (row) => row.status, render: (row) => <span className={`status-pill ${row.status === 'Cerrado' ? 'gray' : row.status === 'En pausa' ? 'orange' : 'green'}`}>{row.status}</span> },
        dateColumn('startDate', 'Fecha inicio'), dateColumn('endDate', 'Fecha fin'),
        { ...dateColumn('nextActionDate', 'Fecha próxima acción'), render: (row) => <NextActionDate record={row} recordType="delivery_project" /> },
        { id: 'serviceNames', label: 'Servicios', value: (row) => (row.serviceNames || []).join(', ') },
        { id: 'nextMilestoneDate', label: 'Fecha próximo hito', type: 'date', value: (row) => milestoneDate(row.id) },
        { id: 'links', label: 'Enlaces', value: (row) => (row.links || []).map((link) => link.title).join(', '), render: (row) => <WorkspaceLinkList links={row.links} /> },
        { id: 'description', label: 'Descripción', value: (row) => row.description, cellClassName: 'cell-truncate-wrap', render: (row) => (row.description ? <span className="cell-truncate" title={row.description}>{row.description}</span> : '—') },
      ]}
      rows={rows} totalCount={records.length} query={query} onQueryChange={setQuery} searchLabel="Buscar proyectos"
      createLabel="Nuevo proyecto" onCreate={() => actions.setEditing({})} showCount={false} showCreate={false} onEdit={actions.setEditing} onDelete={actions.remove} onDetails={setDetail}
      onRowClick={actions.setEditing} rowAriaLabel={(row) => `Editar ${row.name}`}
      emptyMessage="Todavía no hay proyectos." loading={collection.loading} error={collection.error} onRetry={collection.reload} />
    {editing && <RecordDialog eyebrow={EYEBROW} title={editing.id ? 'Editar proyecto' : 'Nuevo proyecto'}
      fields={[
        { id: 'name', label: 'Nombre', required: true, wide: true },
        { id: 'clientId', label: 'Cliente', type: 'select', required: true, placeholder: 'Selecciona un cliente', options: masterOptions(clients, editing.clientId) },
        { id: 'deliveryType', label: 'Tipo de delivery', type: 'select', placeholder: 'Sin definir', options: DELIVERY_TYPES, hint: 'LOB, Otra LOB o Propio.' },
        { id: 'status', label: 'Estado', type: 'select', required: true, placeholder: 'Selecciona un estado', options: DELIVERY_PROJECT_STATUSES },
        { id: 'towerId', label: 'Tower', type: 'select', placeholder: 'Sin tower', options: masterOptions(towers, editing.towerId), hint: 'Opcional.' },
        { id: 'talentId', label: 'Responsable', type: 'select', placeholder: 'Sin responsable', options: masterOptions(talents.records, editing.talentId), hint: 'Opcional. Talento de la sección Personas.' },
        { id: 'opportunityId', label: 'Oportunidad', type: 'select', placeholder: 'Sin oportunidad', options: opportunityChoices.map((item) => ({ value: item.id, label: deliveryProjectOpportunityLabel(item) })), hint: 'Opcional. Se conserva el vínculo existente aunque la oportunidad ya no esté activa.' },
        { id: 'soldAmount', label: 'Importe vendido', type: 'money', hint: 'Opcional. Importe en euros; sin tratamiento de IVA.' },
        { id: 'actualCost', label: 'Coste real', type: 'money', hint: 'Opcional. Importe en euros; sin tratamiento de IVA.' },
        { id: 'startDate', label: 'Fecha inicio', type: 'date' },
        { id: 'endDate', label: 'Fecha fin', type: 'date' },
        { id: 'nextActionDate', label: 'Fecha próxima acción', type: 'date', hint: 'Aparece en el Calendario. Las acciones pendientes con fecha pueden actualizarla.' },
        { id: 'nextMilestoneDate', label: 'Fecha próximo hito', type: 'readonly', compute: () => milestoneDate(editing.id), hint: 'Se calcula a partir del hito persistido más próximo.' },
        { id: 'description', label: 'Descripción', type: 'textarea', wide: true },
        { id: 'serviceIds', label: 'Servicios', type: 'multiselect', options: (values) => buildServiceOptions(services, values.serviceIds || [], currentServiceYear), hint: `Se pueden asignar servicios activos del ejercicio ${currentServiceYear}. Los vínculos históricos se conservan y se pueden quitar.` },
        { id: 'links', label: 'Enlaces', type: 'links' },
      ]}
      initialValues={{
        name: editing.name || '', clientId: editing.clientId || '', towerId: editing.towerId || '', talentId: editing.talentId || '', opportunityId: editing.opportunityId || '',
        soldAmount: editing.soldAmount === null || editing.soldAmount === undefined ? '' : formatAmountInput(String(editing.soldAmount).replace('.', ',')),
        actualCost: editing.actualCost === null || editing.actualCost === undefined ? '' : formatAmountInput(String(editing.actualCost).replace('.', ',')),
        deliveryType: editing.deliveryType || '', status: editing.status || DEFAULT_DELIVERY_PROJECT_STATUS,
        startDate: editing.startDate || '', endDate: editing.endDate || '',
        description: editing.description || '', nextActionDate: editing.nextActionDate || '', serviceIds: [...(editing.serviceIds || [])], links: toWorkspaceLinkForm(editing.links),
      }}
      toPayload={(values) => ({ ...values, links: normalizeWorkspaceLinks(values.links) })}
      validate={validateDeliveryProjectForm} formFields={DELIVERY_PROJECT_FORM_FIELDS} onSave={actions.save} onClose={() => actions.setEditing(null)}>
        {editing.id && <>
          <RecordActions type="delivery-projects" id={editing.id} onMutation={collection.reload} onMilestoneMutation={onMilestoneMutation} />
          <RecordComments kind="delivery-projects" id={editing.id} users={users} currentUserId={currentUserId} onMutation={collection.reload} />
        </>}
      </RecordDialog>}
    {detail && <DetailsDialog eyebrow={EYEBROW} title={detail.name} onClose={() => setDetail(null)} rows={[
      { label: 'Nombre', value: detail.name },
      { label: 'Cliente', value: detail.clientName },
      { label: 'Tower', value: detail.towerName },
      { label: 'Responsable', value: detail.talentName },
      { label: 'Oportunidad', value: projectOpportunityLabel(detail) },
      { label: 'Importe vendido', value: projectMoney(detail.soldAmount) },
      { label: 'Coste real', value: projectMoney(detail.actualCost) },
      { label: 'Tipo de delivery', value: detail.deliveryType },
      { label: 'Estado', value: detail.status },
      { label: 'Fecha inicio', value: detail.startDate },
      { label: 'Fecha fin', value: detail.endDate },
      { label: 'Fecha próxima acción', value: detail.nextActionDate ? <NextActionDate record={detail} recordType="delivery_project" /> : '' },
      { label: 'Fecha próximo hito', value: milestoneDate(detail.id) },
      { label: 'Descripción', value: detail.description },
      { label: 'Servicios', value: (detail.serviceNames || []).join(', ') },
      { label: 'Enlaces', value: <WorkspaceLinkList links={detail.links} /> },
      { label: 'Creado', value: formatDateTime(detail.createdAt) },
      { label: 'Actualizado', value: formatDateTime(detail.updatedAt) },
    ]}>
      <RecordActions type="delivery-projects" id={detail.id} onMutation={collection.reload} onMilestoneMutation={onMilestoneMutation} />
      <RecordComments kind="delivery-projects" id={detail.id} users={users} currentUserId={currentUserId} onMutation={collection.reload} />
    </DetailsDialog>}
    {actions.deleteDialog}
  </>;
}
