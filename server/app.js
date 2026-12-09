import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import {
  clearSessionCookie,
  createLoginThrottle,
  createSession,
  destroySession,
  getSessionUser,
  hashPassword,
  readSessionToken,
  refreshSession,
  serializeSessionCookie,
  timingSafeStringEquals,
  validatePassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  verifyLoginPassword,
  loadAccountUser,
} from './auth.js';
import { assertAccess, assertLimitedReadOnly, assertPasswordChangeNotPending, assertScopedRoute, forbiddenError, resolveRouteAccess } from './authorization.js';
import { assertRecordInScope, effectiveScope, isRecordInScope } from './dataScope.js';
import { changeOwnPassword, routeAdminApi } from './adminApi.js';
import { ADMIN_PROFILE_ID, MEMBER_PROFILE_ID, hasPermission, moduleForRecordType } from '../src/permissions.js';
import { withTransaction } from './db.js';
import { buildMonthlyReport, buildYearAggregates, currentPeriod, ensureMonthlyReports, getMonthlyReport, isValidPeriod, listMonthlyReports, loadReportDataset } from './reports.js';
import { AGREEMENT_ID_PREFIX, IdSpaceExhaustedError, INITIATIVE_ID_PREFIX, nextPrefixedId, OPPORTUNITY_ID_PREFIX } from './ids.js';
import { COMPLETED_INITIATIVE_STAGE, initiativeCategories, initiativePriorities, initiativeStages, initiativeStatuses, opportunityContractTypes, opportunityMarketScopes, opportunityOrigins, opportunityServiceTypes, opportunityTypes, stages } from '../src/data.js';
import { formatCurrency } from '../src/money.js';
import { isIsoDate, parseAiScore, validateOpportunityFields } from '../src/opportunityFields.js';
import { extractMentionIds, newMentionIds } from '../src/mentions.js';
import { earliestPendingDueDate, MILESTONE_ENTITY_PATHS, RECORD_ACTION_ENTITY_TYPES } from '../src/recordActions.js';
import { DELIVERY_TYPES } from '../src/people.js';
import { buildAssignmentMessage, buildMentionMessage } from '../src/notifications.js';
import {
  HttpError,
  assertSameOrigin,
  readJson,
  sendError,
  sendJson,
  sendNoContent,
  serveStatic,
} from './http.js';
import { RESOURCES_PREFIX, routeResourceApi, serveResource } from './resources.js';
import { routeOperationsApi } from './operationsApi.js';
import { deleteWorkspaceLinks, loadWorkspaceLinks, loadWorkspaceLinksByEntity, parseWorkspaceLinks, replaceWorkspaceLinks, sameWorkspaceLinks } from './workspaceLinks.js';

const STAGES = new Set(stages.map(({ id }) => id));
const OPPORTUNITY_ORIGINS = new Set(opportunityOrigins);
const OUTCOMES = new Set(['won', 'lost', 'discarded']);
const OPPORTUNITY_TYPE_IDS = new Set(opportunityTypes.map(({ id }) => id));
const RESULT_STAGE = 'result';
const DELIVERY_TYPE_VALUES = new Set(DELIVERY_TYPES);
const INITIATIVE_STAGE_IDS = new Set(initiativeStages.map(({ id }) => id));
const INITIATIVE_CATEGORIES = new Set(initiativeCategories);
const INITIATIVE_PRIORITIES = new Set(initiativePriorities);
const INITIATIVE_STATUS_IDS = new Set(initiativeStatuses.map(({ id }) => id));

const FIELD_LIMITS = {
  title: 160,
  account: 120,
  amount: 40,
  tower: 60,
  owner: 80,
  due: 40,
};

/** Field names a PATCH may touch. The order also drives the `updated` event payload. */
const EDITABLE_FIELDS = [
  'title', 'account', 'amount', 'stage', 'tower', 'owner', 'due', 'tags', 'number',
  'client_id', 'tower_id', 'owner_id', 'bid_manager_id', 'qa_percent', 'closure_reason',
  'origin', 'probability', 'resolution_date', 'next_milestone', 'next_milestone_date', 'delivery_type',
  'need', 'initiative_id', 'outcome', 'pep', 'opportunity_type', 'registry_id', 'assigned_user_id',
  'next_action_date', 'delivery_deadline', 'start_date', 'end_date', 'ai_score', 'reusable',
  'reusable_reason', 'market_scope', 'contract_type', 'service_type', 'added_value', 'services_added_value',
];

/** Opportunity date columns added with "Fecha resolución", and the API name their errors report. */
const OPPORTUNITY_DATE_FIELDS = {
  resolution_date: 'resolutionDate', delivery_deadline: 'deliveryDeadline', start_date: 'startDate', end_date: 'endDate',
};

/** Columns whose change re-checks the cross-field rules of src/opportunityFields.js. */
const OPPORTUNITY_FIELD_RULE_COLUMNS = new Set([
  'start_date', 'end_date', 'ai_score', 'reusable', 'reusable_reason', 'amount', 'added_value', 'services_added_value',
]);

/** Optional external registry reference shared by opportunities and framework agreements. */
const REGISTRY_ID_LIMIT = 120;
/** UI label of `registry_id`: opportunities call it "ICRM", framework agreements keep "ID registro". */
const OPPORTUNITY_REGISTRY_LABEL = 'ICRM';

function parseRegistryId(value, label = 'ID registro') {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw validationError(`El campo "${label}" debe ser texto.`, 'registryId');
  const trimmed = value.trim();
  if (trimmed.length > REGISTRY_ID_LIMIT) {
    throw validationError(`El campo "${label}" no puede superar los ${REGISTRY_ID_LIMIT} caracteres.`, 'registryId');
  }
  return trimmed;
}

/** Opportunity type whose client is optional: staffing requests may arrive before a client exists. */
const CLIENT_OPTIONAL_OPPORTUNITY_TYPE = 'staffing';

/**
 * Pliego and Oferta opportunities need a client; Staffing does not. Legacy rows without a type
 * are not checked, so they stay editable until someone picks a type.
 */
function assertOpportunityClient({ opportunityType, clientId }) {
  if (!opportunityType || opportunityType === CLIENT_OPTIONAL_OPPORTUNITY_TYPE) return;
  if (!clientId) {
    throw validationError('Selecciona el cliente: es obligatorio salvo en oportunidades de dotación de personal.', 'clientId');
  }
}

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const EMAIL_MAX_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const defaultLogger = { error: (message) => console.error(message) };

function validationError(message, field = undefined) {
  return new HttpError(400, 'validation_error', message, field);
}

function notFoundError() {
  return new HttpError(404, 'not_found', 'La oportunidad no existe.');
}

// ---------------------------------------------------------------------------
// Physical deletion guarded by relations
// ---------------------------------------------------------------------------

/** Joins Spanish list items: "a", "a y b", "a, b y c". */
function joinSpanish(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
}

/**
 * Each check is [SQL returning `count` for the `$id` parameter, singular noun, plural noun].
 * Archived records are counted on purpose: they still reference the record.
 * Throws a 409 that names every blocking relation.
 */
function assertNoReferences(db, id, { code, subject, checks }) {
  const parts = [];
  for (const [sql, singular, plural] of checks) {
    const count = Number(db.prepare(sql).get({ id })?.count ?? 0);
    if (count > 0) parts.push(`${count} ${count === 1 ? singular : plural}`);
  }
  if (parts.length > 0) {
    throw new HttpError(409, code, `No se puede eliminar ${subject}: tiene vínculos con ${joinSpanish(parts)}.`);
  }
}

/** Actions, their comments, record comments, workspace links, entity events and notifications belong only to their record. */
function deleteOwnedRecordRows(db, type, id) {
  db.prepare(
    'DELETE FROM record_action_comments WHERE action_id IN (SELECT id FROM record_actions WHERE entity_type = ? AND entity_id = ?)',
  ).run(type, id);
  db.prepare('DELETE FROM record_actions WHERE entity_type = ? AND entity_id = ?').run(type, id);
  db.prepare('DELETE FROM entity_comments WHERE entity_type = ? AND entity_id = ?').run(type, id);
  db.prepare('DELETE FROM workspace_links WHERE entity_type = ? AND entity_id = ?').run(type, id);
  // Notifications point at the record; once it is gone they would only lead to a dead end.
  db.prepare('DELETE FROM notifications WHERE entity_type = ? AND entity_id = ?').run(type, id);
}

/**
 * `DELETE` physically removes an opportunity or initiative with everything that belongs only
 * to it. Archiving is a separate action (`POST /:id/archive`). An initiative that already
 * generated opportunities (archived ones included) cannot be deleted.
 */
function auditOwnedRowsBeforeDelete(db, type, id, user, now) {
  for (const item of db.prepare('SELECT id, text, kind, due_date, status, milestone_id, project_milestone_id FROM record_actions WHERE entity_type = ? AND entity_id = ?').all(type, id)) {
    const milestoneId = item.milestone_id || item.project_milestone_id || '';
    appendEntityEvent(db, { type, id, user, action: item.kind === 'note' ? 'note_deleted' : 'action_deleted', detail: { actionId: item.id, text: item.text, dueDate: item.due_date, status: item.status, milestoneId, removedWithRecord: true }, now });
  }
  for (const item of db.prepare('SELECT id, body FROM entity_comments WHERE entity_type = ? AND entity_id = ?').all(type, id)) {
    appendEntityEvent(db, { type, id, user, action: 'comment_deleted', detail: { commentId: item.id, body: item.body, removedWithRecord: true }, now });
  }
  const milestoneTable = { opportunity: ['opportunity_milestones', 'opportunity_id'], delivery_project: ['project_milestones', 'project_id'] }[type];
  if (milestoneTable) {
    for (const item of db.prepare(`SELECT id, title, due_date FROM ${milestoneTable[0]} WHERE ${milestoneTable[1]} = ?`).all(id)) {
      appendEntityEvent(db, { type, id, user, action: 'milestone_deleted', detail: { milestoneId: item.id, title: item.title, dueDate: item.due_date, removedWithRecord: true }, now });
    }
  }
}

function deleteRecord(ctx, req, res, type, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    if (type === 'initiative') {
      const existing = ctx.db.prepare('SELECT * FROM initiatives WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'not_found', 'La iniciativa no existe.');
      const generated = Number(ctx.db.prepare('SELECT COUNT(*) AS count FROM opportunities WHERE initiative_id = ?').get(id).count);
      if (generated > 0) {
        throw new HttpError(
          409,
          'initiative_in_use',
          `No se puede eliminar la iniciativa «${existing.title}»: ya generó ${generated} ${generated === 1 ? 'oportunidad' : 'oportunidades'}.`,
        );
      }
      auditOwnedRowsBeforeDelete(ctx.db, 'initiative', id, user, now);
      deleteOwnedRecordRows(ctx.db, 'initiative', id);
      for (const table of INITIATIVE_JOIN_TABLES) ctx.db.prepare(`DELETE FROM ${table} WHERE initiative_id = ?`).run(id);
      appendEntityEvent(ctx.db, { type: 'initiative', id, user, action: 'deleted', detail: { title: existing.title }, now });
      ctx.db.prepare('DELETE FROM initiatives WHERE id = ?').run(id);
      return;
    }
    const existing = ctx.db.prepare('SELECT * FROM opportunities WHERE id = ?').get(id);
    if (!existing) throw notFoundError();
    auditOwnedRowsBeforeDelete(ctx.db, 'opportunity', id, user, now);
    deleteOwnedRecordRows(ctx.db, 'opportunity', id);
    appendEntityEvent(ctx.db, { type: 'opportunity', id, user, action: 'deleted', detail: { title: existing.title, account: existing.account, stage: existing.stage }, now });
    ctx.db.prepare('DELETE FROM card_events WHERE card_id = ?').run(id);
    ctx.db.prepare('DELETE FROM opportunity_towers WHERE opportunity_id = ?').run(id);
    ctx.db.prepare('DELETE FROM opportunity_lobs WHERE opportunity_id = ?').run(id);
    ctx.db.prepare('DELETE FROM opportunity_services WHERE opportunity_id = ?').run(id);
    ctx.db.prepare('DELETE FROM opportunities WHERE id = ?').run(id);
  });
  sendJson(res, 200, { deleted: true });
}

/** Join tables owned by an initiative; deleting the initiative deletes its rows. */
const INITIATIVE_JOIN_TABLES = ['initiative_services', 'initiative_lobs', 'initiative_towers'];

/** Relations that block deleting a master record. */
const MASTER_DELETE_RULES = {
  clients: {
    code: 'client_in_use',
    subject: 'el cliente',
    checks: [
      ['SELECT COUNT(*) AS count FROM opportunities WHERE client_id = $id', 'oportunidad', 'oportunidades'],
      ['SELECT COUNT(*) AS count FROM initiatives WHERE client_id = $id', 'iniciativa', 'iniciativas'],
      ['SELECT COUNT(*) AS count FROM framework_agreements WHERE client_id = $id', 'acuerdo marco', 'acuerdos marco'],
      ['SELECT COUNT(*) AS count FROM assignments WHERE client_id = $id', 'asignación de talento', 'asignaciones de talento'],
      ['SELECT COUNT(*) AS count FROM delivery_projects WHERE client_id = $id', 'proyecto', 'proyectos'],
    ],
  },
  towers: {
    code: 'tower_in_use',
    subject: 'la tower',
    checks: [
      [
        `SELECT COUNT(*) AS count FROM opportunities
          WHERE tower_id = $id OR id IN (SELECT opportunity_id FROM opportunity_towers WHERE tower_id = $id)`,
        'oportunidad',
        'oportunidades',
      ],
      [
        `SELECT COUNT(*) AS count FROM initiatives
          WHERE tower_id = $id OR id IN (SELECT initiative_id FROM initiative_towers WHERE tower_id = $id)`,
        'iniciativa',
        'iniciativas',
      ],
      ['SELECT COUNT(*) AS count FROM assignments WHERE tower_id = $id', 'asignación de talento', 'asignaciones de talento'],
      ['SELECT COUNT(*) AS count FROM delivery_projects WHERE tower_id = $id', 'proyecto', 'proyectos'],
      [
        `SELECT COUNT(*) AS count FROM talents
          WHERE primary_tower_id = $id OR id IN (SELECT talent_id FROM talent_towers WHERE tower_id = $id)`,
        'talento',
        'talentos',
      ],
    ],
  },
  lobs: {
    code: 'lob_in_use',
    subject: 'la LoB',
    checks: [
      ['SELECT COUNT(*) AS count FROM towers WHERE lob_id = $id', 'tower', 'towers'],
      ['SELECT COUNT(*) AS count FROM opportunity_lobs WHERE lob_id = $id', 'oportunidad', 'oportunidades'],
      ['SELECT COUNT(*) AS count FROM initiative_lobs WHERE lob_id = $id', 'iniciativa', 'iniciativas'],
      ['SELECT COUNT(*) AS count FROM assignments WHERE lob_id = $id', 'asignación de talento', 'asignaciones de talento'],
      ['SELECT COUNT(*) AS count FROM talent_lobs WHERE lob_id = $id', 'talento', 'talentos'],
    ],
  },
  services: {
    code: 'service_in_use',
    subject: 'el servicio',
    checks: [
      ['SELECT COUNT(*) AS count FROM opportunity_services WHERE service_id = $id', 'oportunidad', 'oportunidades'],
      ['SELECT COUNT(*) AS count FROM initiative_services WHERE service_id = $id', 'iniciativa', 'iniciativas'],
      ['SELECT COUNT(*) AS count FROM project_services WHERE service_id = $id', 'aplicación NAQ', 'aplicaciones NAQ'],
      ['SELECT COUNT(*) AS count FROM delivery_project_services WHERE service_id = $id', 'proyecto', 'proyectos'],
    ],
  },
  people: {
    code: 'person_in_use',
    subject: 'el responsable',
    checks: [
      ['SELECT COUNT(*) AS count FROM towers WHERE responsible_id = $id', 'tower', 'towers'],
      ['SELECT COUNT(*) AS count FROM opportunities WHERE owner_id = $id OR bid_manager_id = $id', 'oportunidad', 'oportunidades'],
      ['SELECT COUNT(*) AS count FROM initiatives WHERE owner_id = $id OR bid_manager_id = $id', 'iniciativa', 'iniciativas'],
      ['SELECT COUNT(*) AS count FROM framework_agreements WHERE owner_id = $id', 'acuerdo marco', 'acuerdos marco'],
    ],
  },
};

/** Physically deletes a master record and its own history, unless something references it. */
function deleteMaster(ctx, res, kind, id) {
  const { table } = MASTER_CONFIG[kind];
  withTransaction(ctx.db, () => {
    const current = ctx.db.prepare(`SELECT id, name FROM ${table} WHERE id = ?`).get(id);
    if (!current) throw new HttpError(404, 'not_found', 'El registro no existe.');
    const rule = MASTER_DELETE_RULES[kind];
    assertNoReferences(ctx.db, id, { ...rule, subject: `${rule.subject} «${current.name}»` });
    ctx.db.prepare('DELETE FROM entity_events WHERE entity_type = ? AND entity_id = ?').run(kind, id);
    if (kind === 'services') deleteWorkspaceLinks(ctx.db, SERVICE_ENTITY_TYPE, id);
    ctx.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  });
  sendJson(res, 200, { deleted: true });
}

/** Nothing references framework agreements, so they are always deletable with their history and links. */
function deleteAgreement(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT * FROM framework_agreements WHERE id = ?').get(id);
    if (!existing) {
      throw new HttpError(404, 'not_found', 'El acuerdo marco no existe.');
    }
    auditOwnedRowsBeforeDelete(ctx.db, AGREEMENT_ENTITY_TYPE, id, user, now);
    deleteOwnedRecordRows(ctx.db, AGREEMENT_ENTITY_TYPE, id);
    appendEntityEvent(ctx.db, { type: AGREEMENT_ENTITY_TYPE, id, user, action: 'deleted', detail: { title: existing.title }, now });
    ctx.db.prepare('DELETE FROM framework_agreements WHERE id = ?').run(id);
  });
  sendJson(res, 200, { deleted: true });
}

function unauthorizedError() {
  return new HttpError(401, 'unauthorized', 'La sesión no es válida o ha expirado.');
}

function isUniqueViolation(error) {
  return error?.errcode === 2067 || /UNIQUE constraint failed/.test(error?.message ?? '');
}

/** Account payload of /api/me, login and register: identity, profile and effective permissions. */
function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    profile: { id: user.profileId, name: user.profileName },
    permissions: user.permissions,
    scopes: user.scopes,
    mustChangePassword: Boolean(user.mustChangePassword),
    limited: Boolean(user.limited),
  };
}

function safeParseJson(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function loadJoinRows(db, table, valueTable, ownerColumn, valueColumn, ownerId) {
  // Linked services carry their fiscal year so the UI can label services from other years.
  const extraColumns = valueTable === 'services' ? ', v.year' : '';
  return db
    .prepare(
      `SELECT v.id, v.name, v.status${extraColumns} FROM ${table} j
         JOIN ${valueTable} v ON v.id = j.${valueColumn}
        WHERE j.${ownerColumn} = ?
        ORDER BY v.name COLLATE NOCASE`,
    )
    .all(ownerId);
}

function replaceJoinRows(db, table, ownerColumn, ownerId, valueColumn, ids) {
  db.prepare(`DELETE FROM ${table} WHERE ${ownerColumn} = ?`).run(ownerId);
  const insert = db.prepare(`INSERT OR IGNORE INTO ${table} (${ownerColumn}, ${valueColumn}) VALUES (?, ?)`);
  for (const id of ids) insert.run(ownerId, id);
}

/** Optional euro value as displayed by the API ('' when unset), like the formatted `amount`. */
function formatOptionalCurrency(value) {
  return value === null || value === undefined ? '' : formatCurrency(Number(value));
}

function mapOpportunity(row, db) {
  const towers = db ? loadJoinRows(db, 'opportunity_towers', 'towers', 'opportunity_id', 'tower_id', row.id) : [];
  const lobs = db ? loadJoinRows(db, 'opportunity_lobs', 'lobs', 'opportunity_id', 'lob_id', row.id) : [];
  const services = db ? loadJoinRows(db, 'opportunity_services', 'services', 'opportunity_id', 'service_id', row.id) : [];
  const links = db ? loadWorkspaceLinks(db, 'opportunity', row.id) : [];
  const initiative = row.initiative_id && db
    ? db.prepare('SELECT id, title FROM initiatives WHERE id = ?').get(row.initiative_id)
    : null;
  const amountValue = Number(parseAmount(row.amount));
  const probability = row.probability === null || row.probability === undefined ? null : Number(row.probability);
  const qaPercent = Number(row.qa_percent || 0);

  return {
    id: row.id,
    title: row.title,
    account: row.linked_client_name || row.account || '',
    amount: formatCurrency(amountValue),
    stage: row.stage,
    tower: row.linked_tower_name || row.tower || towers[0]?.name || '',
    owner: row.linked_owner_name || row.owner || '',
    due: row.due,
    tags: safeParseJson(row.tags, []),
    number: row.number || '',
    clientId: row.client_id || '',
    towerId: row.tower_id || '',
    ownerId: row.owner_id || '',
    bidManagerId: row.bid_manager_id || '',
    bidManager: row.linked_bid_manager_name || '',
    qaPercent,
    closureReason: row.closure_reason || '',
    origin: row.origin || '',
    probability,
    resolutionDate: row.resolution_date || '',
    nextMilestone: row.next_milestone || '',
    nextMilestoneDate: row.next_milestone_date || '',
    deliveryType: row.delivery_type || '',
    nextActionDate: row.next_action_date || '',
    deliveryDeadline: row.delivery_deadline || '',
    startDate: row.start_date || '',
    endDate: row.end_date || '',
    aiScore: row.ai_score === null || row.ai_score === undefined ? null : Number(row.ai_score),
    reusable: Boolean(row.reusable),
    reusableReason: row.reusable_reason || '',
    marketScope: row.market_scope || '',
    contractType: row.contract_type || '',
    serviceType: row.service_type || '',
    addedValue: formatOptionalCurrency(row.added_value),
    servicesAddedValue: formatOptionalCurrency(row.services_added_value),
    need: row.need || '',
    initiativeId: row.initiative_id || '',
    initiativeTitle: initiative?.title || '',
    outcome: row.outcome || '',
    opportunityType: row.opportunity_type || '',
    registryId: row.registry_id || '',
    assignedUserId: row.assigned_user_id || '',
    assignedUserName: row.assigned_user_name || '',
    pep: row.pep || '',
    archivedAt: row.archived_at || '',
    archivedByName: row.archived_by_name || '',
    towers,
    lobs,
    services,
    links,
    qaWeightedAmount: (amountValue * qaPercent) / 100,
    // Weighted amount applies the closing probability to the QE amount (amount x QA share).
    weightedAmount: probability === null ? null : (((amountValue * qaPercent) / 100) * probability) / 100,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const OPPORTUNITY_DISPLAY_SELECT = `
  SELECT opportunities.*,
         clients.name AS linked_client_name,
         towers.name AS linked_tower_name,
          people.name AS linked_owner_name,
          bid_managers.name AS linked_bid_manager_name,
          assigned_users.name AS assigned_user_name
    FROM opportunities
    LEFT JOIN clients ON clients.id = opportunities.client_id
    LEFT JOIN towers ON towers.id = opportunities.tower_id
     LEFT JOIN people ON people.id = opportunities.owner_id
     LEFT JOIN people AS bid_managers ON bid_managers.id = opportunities.bid_manager_id
     LEFT JOIN users AS assigned_users ON assigned_users.id = opportunities.assigned_user_id`;

function getOpportunityForDisplay(db, id) {
  return db.prepare(`${OPPORTUNITY_DISPLAY_SELECT} WHERE opportunities.id = ?`).get(id);
}

/** Entity type of services in workspace_links (entity_events keep the master kind 'services'). */
const SERVICE_ENTITY_TYPE = 'service';

/** `links` (services only) are the record's Workspace links. */
function mapMaster(row, kind, links = []) {
  const mapped = { id: row.id, name: row.name, sector: row.sector ?? undefined, email: row.email ?? undefined, description: row.description ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at };
  if (kind === 'towers') {
    mapped.responsibleId = row.responsible_id || '';
    mapped.responsibleName = row.responsible_name || '';
    mapped.lobId = row.lob_id || '';
    mapped.lobName = row.lob_name || '';
    return mapped;
  }
  mapped.active = row.status === 'active';
  if (kind === 'services') {
    mapped.year = row.year;
    mapped.links = links;
  }
  return mapped;
}

function mapInitiative(row, db, user = null) {
  const services = db ? loadJoinRows(db, 'initiative_services', 'services', 'initiative_id', 'service_id', row.id) : [];
  const lobs = db ? loadJoinRows(db, 'initiative_lobs', 'lobs', 'initiative_id', 'lob_id', row.id) : [];
  const towers = db ? loadJoinRows(db, 'initiative_towers', 'towers', 'initiative_id', 'tower_id', row.id) : [];
  const links = db ? loadWorkspaceLinks(db, 'initiative', row.id) : [];
  const opportunities = db
    ? db
        .prepare(
          `SELECT id, title, stage, amount, owner, resolution_date, outcome, archived_at
             FROM opportunities WHERE initiative_id = ? ORDER BY created_at DESC, id DESC`,
        )
        .all(row.id)
         .filter((item) => !user || isRecordInScope(db, user, 'opportunities', 'opportunity', item.id))
         .map((item) => ({
          id: item.id,
          title: item.title,
          stage: item.stage,
          amount: formatCurrency(Number(parseAmount(item.amount))),
          owner: item.owner || '',
          resolutionDate: item.resolution_date || '',
          outcome: item.outcome || '',
          archived: Boolean(item.archived_at),
        }))
    : [];

  return {
    id: row.id,
    title: row.title,
    category: row.category,
    clientId: row.client_id || '',
    clientName: row.client_name || '',
    priority: row.priority || 'Media',
    nextAction: row.next_action || '',
    nextActionDate: row.next_action_date || '',
    description: row.description || '',
    operationalStatus: row.operational_status || 'active',
    assignedUserId: row.assigned_user_id || '',
    assignedUserName: row.assigned_user_name || '',
    stage: row.stage,
    deliveryType: row.delivery_type || '',
    services,
    lobs,
    towers,
    lobIds: lobs.map((item) => item.id),
    towerIds: towers.map((item) => item.id),
    links,
    opportunities,
    linkedOpportunityCount: opportunities.length,
    archivedAt: row.archived_at || '',
    archivedByName: row.archived_by_name || '',
    // Historical values stay readable even though the active form no longer edits them.
    towerId: row.tower_id || '',
    ownerId: row.owner_id || '',
    bidManagerId: row.bid_manager_id || '',
    amount: row.amount,
    qaPercent: Number(row.qa_percent),
    status: row.status,
    closureReason: row.closure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Entity type used by framework agreements in entity_events and workspace_links. */
const AGREEMENT_ENTITY_TYPE = 'agreement';

function mapAgreement(row, db) {
  const links = db ? loadWorkspaceLinks(db, AGREEMENT_ENTITY_TYPE, row.id) : [];
  return { id: row.id, title: row.title, clientId: row.client_id || '', ownerId: row.owner_id || '', endDate: row.end_date, nextActionDate: row.next_action_date || '', amount: Number(row.amount) || 0, notes: row.notes || '', registryId: row.registry_id || '', assignedUserId: row.assigned_user_id || '', assignedUserName: row.assigned_user_name || '', deliveryType: row.delivery_type || '', links, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at };
}

function mapEvent(row) {
  return {
    id: Number(row.id),
    action: row.action,
    detail: safeParseJson(row.detail, {}),
    userName: row.user_name,
    createdAt: row.created_at,
  };
}

function parseTextField(value, field, maxLength) {
  if (value === undefined || value === null) {
    throw validationError(`El campo "${field}" es obligatorio.`, field);
  }
  if (typeof value !== 'string') {
    throw validationError(`El campo "${field}" debe ser texto.`, field);
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    throw validationError(`El campo "${field}" no puede estar vacío.`, field);
  }
  if (trimmed.length > maxLength) {
    throw validationError(`El campo "${field}" no puede superar los ${maxLength} caracteres.`, field);
  }
  return trimmed;
}

function parseEmail(value) {
  if (typeof value !== 'string') {
    throw validationError('El email es obligatorio.');
  }
  const email = value.trim().toLowerCase();
  if (email.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(email)) {
    throw validationError('El email no tiene un formato válido.');
  }
  return email;
}

function parseName(value) {
  if (typeof value !== 'string') {
    throw validationError('El nombre es obligatorio.');
  }
  const name = value.trim();
  if (name.length === 0) {
    throw validationError('El nombre es obligatorio.');
  }
  if (name.length > 80) {
    throw validationError('El nombre no puede superar los 80 caracteres.');
  }
  return name;
}

function parseStage(value) {
  if (typeof value !== 'string' || !STAGES.has(value.trim())) {
    throw validationError(`La etapa debe ser una de: ${[...STAGES].join(', ')}.`);
  }
  return value.trim();
}

function parseAmount(value) {
  if (value === undefined || value === null || value === '') throw validationError('El importe es obligatorio.', 'amount');
  const raw = typeof value === 'number' ? String(value) : String(value ?? '').trim();
  const clean = raw.replace(/\s|€|EUR/g, '');
  const normalized = clean.includes(',')
    ? clean.replace(/\./g, '').replace(',', '.')
    : (/^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, '') : clean);
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount < 0) throw validationError('El importe debe ser un número no negativo.', 'amount');
  return String(amount);
}

function parsePercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) throw validationError('El porcentaje de participación QA debe estar entre 0 y 100.', 'qaPercent');
  return number;
}

function parseProbability(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100) {
    throw validationError('La probabilidad de cierre debe ser un número entre 0 y 100.', 'probability');
  }
  return Math.trunc(number);
}

function parseOrigin(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !OPPORTUNITY_ORIGINS.has(value.trim())) {
    throw validationError(`El origen debe ser uno de: ${[...OPPORTUNITY_ORIGINS].join(', ')}.`);
  }
  return value.trim();
}

function parseOutcome(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !OUTCOMES.has(value.trim())) {
    throw validationError('El resultado debe ser Ganada, Perdida o Descartada.', 'outcome');
  }
  return value.trim();
}

function parseDeliveryType(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !DELIVERY_TYPE_VALUES.has(value.trim())) {
    throw validationError('El Tipo de Delivery debe ser LOB, Otra LOB o Propio.', 'deliveryType');
  }
  return value.trim();
}

/**
 * Opportunity type is required whenever it is sent (create always sends it). A PATCH
 * that omits it never reaches this parser, so legacy rows with NULL stay editable.
 */
function parseOpportunityType(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    throw validationError('El tipo de oportunidad es obligatorio (Pliego, Oferta o Dotación de personal).', 'opportunityType');
  }
  if (typeof value !== 'string' || !OPPORTUNITY_TYPE_IDS.has(value.trim())) {
    throw validationError('El tipo de oportunidad debe ser Pliego, Oferta o Dotación de personal.', 'opportunityType');
  }
  return value.trim();
}

function parseOptionalDate(value, field) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !isIsoDate(value.trim())) {
    throw validationError(`El campo "${field}" debe ser una fecha válida (AAAA-MM-DD).`, field);
  }
  return value.trim();
}

function parseShortText(value, maxLength = 240) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/** Optional select of a src/data.js enumeration: '' when empty, else one of its ids. */
function parseOptionId(value, options, field, label) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return '';
  const id = typeof value === 'string' ? value.trim() : '';
  if (!options.some((option) => option.id === id)) {
    throw validationError(`El campo "${label}" debe ser uno de: ${options.map((option) => option.label).join(', ')}.`, field);
  }
  return id;
}

/** "Scoring calificación IA": null when empty, else 1-10 (comma or dot decimals, two at most). */
function parseAiScoreField(value) {
  const score = parseAiScore(value);
  const message = validateOpportunityFields({ aiScore: score }).aiScore;
  if (message) throw validationError(message, 'aiScore');
  return score;
}

/** "Reutilizable": a boolean (0/1 also accepted), stored as 0/1. Missing means false. */
function parseReusable(value) {
  if (value === undefined || value === null) return 0;
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  throw validationError('El campo "Reutilizable" debe ser verdadero o falso.', 'reusable');
}

/** "Motivo" of a reusable opportunity; the 2000-character limit is a cross-field rule. */
function parseReusableReason(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Optional euro value ("Valor añadido", "VA Servicios"): null when empty, else a number >= 0. */
function parseOptionalMoney(value, field, label) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  let amount;
  try {
    amount = Number(parseAmount(value));
  } catch {
    throw validationError(`El campo "${label}" debe ser un importe igual o superior a cero.`, field);
  }
  return Math.round(amount * 100) / 100;
}

/** Throws the first broken cross-field rule of src/opportunityFields.js as a 400 with its field. */
function assertOpportunityFields(values) {
  const errors = validateOpportunityFields({
    startDate: values.start_date,
    endDate: values.end_date,
    aiScore: values.ai_score,
    reusable: Boolean(values.reusable),
    reusableReason: values.reusable_reason,
    amount: Number(values.amount) || 0,
    addedValue: values.added_value,
    servicesAddedValue: values.services_added_value,
  });
  const [field] = Object.keys(errors);
  if (field) throw validationError(errors[field], field);
}

const INTERNAL_INITIATIVE_ORIGIN = 'Iniciativa interna';

/** An internal-initiative origin must point at the initiative that generated the opportunity. */
function assertOriginInitiative(origin, initiativeId) {
  if (origin === INTERNAL_INITIATIVE_ORIGIN && !initiativeId) {
    throw validationError('Selecciona la iniciativa de origen para el origen «Iniciativa interna».', 'initiativeId');
  }
}

function optionalInitiativeId(db, value) {
  if (value === undefined || value === null || value === '') return null;
  const found = db.prepare('SELECT id FROM initiatives WHERE id = ? AND archived_at IS NULL').get(value);
  if (typeof value !== 'string' || !found) {
    throw validationError('La iniciativa seleccionada no existe o está archivada.', 'initiativeId');
  }
  return value;
}

function parseIdList(value, field) {
  if (value === undefined || value === null || value === '') return [];
  if (!Array.isArray(value)) throw validationError(`"${field}" debe ser una lista de identificadores.`);
  const ids = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw validationError(`"${field}" debe ser una lista de identificadores.`);
    }
    const id = item.trim();
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Fiscal year ("ejercicio") used for new service assignments, from the injectable clock. */
function currentServiceYear(ctx) {
  return ctx.now().getFullYear();
}

function linkedServiceIds(db, table, ownerColumn, ownerId) {
  return db.prepare(`SELECT service_id FROM ${table} WHERE ${ownerColumn} = ?`).all(ownerId).map((row) => row.service_id);
}

/**
 * Only active services of the current fiscal year can be newly assigned. Services already
 * linked (from earlier years, or deactivated later) are kept when they are sent again.
 */
function assertAssignableServices(ctx, ids, linkedIds = []) {
  const year = currentServiceYear(ctx);
  const find = ctx.db.prepare('SELECT id, name, status, year FROM services WHERE id = ?');
  for (const id of ids) {
    if (linkedIds.includes(id)) continue;
    const service = find.get(id);
    if (!service || service.status !== 'active') {
      throw validationError('El registro seleccionado en "servicios" no existe o está inactivo.');
    }
    if (service.year !== year) {
      const hasCurrentServices = ctx.db.prepare("SELECT 1 FROM services WHERE year = ? AND status = 'active' LIMIT 1").get(year);
      const hint = hasCurrentServices ? '' : ` Crea o copia los servicios del ejercicio ${year} en Datos maestros > Servicios.`;
      throw validationError(
        `El servicio «${service.name}» pertenece al ejercicio ${service.year}: solo se pueden asignar servicios activos del ejercicio ${year}.${hint}`,
      );
    }
  }
}

function parseInitiativeStage(value) {
  if (value === undefined || value === null || value === '') return 'pending';
  if (typeof value !== 'string' || !INITIATIVE_STAGE_IDS.has(value.trim())) {
    throw validationError(`La etapa de la iniciativa debe ser una de: ${[...INITIATIVE_STAGE_IDS].join(', ')}.`);
  }
  return value.trim();
}

function parseInitiativeCategory(value) {
  if (value === undefined || value === null || value === '') return 'Otros';
  if (typeof value !== 'string' || !INITIATIVE_CATEGORIES.has(value.trim())) {
    throw validationError('La categoría de la iniciativa no es válida.');
  }
  return value.trim();
}

function parseInitiativePriority(value) {
  if (value === undefined || value === null || value === '') return 'Media';
  if (typeof value !== 'string' || !INITIATIVE_PRIORITIES.has(value.trim())) {
    throw validationError('La prioridad debe ser Alta, Media o Baja.');
  }
  return value.trim();
}

function parseInitiativeStatus(value) {
  if (value === undefined || value === null || value === '') return 'active';
  if (typeof value !== 'string' || !INITIATIVE_STATUS_IDS.has(value.trim())) {
    throw validationError('El estado operativo debe ser active, paused o discarded.');
  }
  return value.trim();
}

function optionalId(db, table, value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !db.prepare(`SELECT id FROM ${table} WHERE id = ? AND status = 'active'`).get(value)) {
    throw validationError(`El registro seleccionado en "${field}" no existe o está inactivo.`);
  }
  return value;
}

function optionalTowerId(db, value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !db.prepare('SELECT id FROM towers WHERE id = ?').get(value)) {
    throw validationError('La tower seleccionada no existe.');
  }
  return value;
}

function appendEntityEvent(db, { type, id, user, action, detail = {}, now }) {
  db.prepare(`INSERT INTO entity_events (entity_type, entity_id, user_id, user_name, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(type, id, user?.id ?? null, user?.name ?? 'Sistema', action, JSON.stringify(detail), now);
}

/** "Asignado a": an existing user account id, or null when empty (unassigned). */
function parseAssignedUserId(db, value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !db.prepare('SELECT id FROM users WHERE id = ?').get(value)) {
    throw validationError('El usuario seleccionado en "Asignado a" no existe.');
  }
  return value;
}

/**
 * Notifies a user that `actor` assigned them a record. Callers run it inside the write
 * transaction of the assignment. Self-assignment and unassignment never notify.
 */
function notifyAssignment(db, { recipientId, actor, entityType, entityId, entityTitle, now }) {
  if (!recipientId || recipientId === actor?.id) return;
  const actorName = actor?.name || 'Sistema';
  db.prepare(
    `INSERT INTO notifications (id, user_id, actor_user_id, actor_name, kind, entity_type, entity_id, entity_title, message, created_at, read_at)
     VALUES (?, ?, ?, ?, 'assignment', ?, ?, ?, ?, ?, NULL)`,
  ).run(
    randomUUID(), recipientId, actor?.id ?? null, actorName, entityType, entityId, entityTitle,
    buildAssignmentMessage({ actorName, entityType, entityId, entityTitle }), now,
  );
}

function parseTags(value) {
  if (!Array.isArray(value)) {
    throw validationError('Las etiquetas deben ser una lista de textos.');
  }
  if (value.length > MAX_TAGS) {
    throw validationError(`No se permiten más de ${MAX_TAGS} etiquetas.`);
  }
  const tags = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      throw validationError('Las etiquetas deben ser una lista de textos.');
    }
    const tag = item.trim();
    if (tag === '') continue;
    if (tag.length > MAX_TAG_LENGTH) {
      throw validationError(`Cada etiqueta no puede superar los ${MAX_TAG_LENGTH} caracteres.`);
    }
    tags.push(tag);
  }
  return tags;
}

/** Normalizes a single editable field into the exact string stored in SQLite. */
function normalizeFieldValue(db, field, value) {
  if (field === 'stage') return parseStage(value);
  if (field === 'tags') return JSON.stringify(parseTags(value));
  if (field === 'amount') return parseAmount(value);
  if (field === 'qa_percent') return parsePercent(value);
  if (field === 'client_id') return optionalId(db, 'clients', value, 'cliente');
  if (field === 'tower_id') return optionalTowerId(db, value);
  if (field === 'owner_id' || field === 'bid_manager_id') return optionalId(db, 'people', value, 'responsable');
  if (field === 'origin') return parseOrigin(value);
  if (field === 'outcome') return parseOutcome(value);
  if (field === 'opportunity_type') return parseOpportunityType(value);
  if (field === 'registry_id') return parseRegistryId(value, OPPORTUNITY_REGISTRY_LABEL);
  if (field === 'probability') return parseProbability(value);
  if (field === 'next_milestone_date' || field === 'next_action_date') return parseOptionalDate(value, field);
  if (Object.hasOwn(OPPORTUNITY_DATE_FIELDS, field)) return parseOptionalDate(value, OPPORTUNITY_DATE_FIELDS[field]);
  if (field === 'ai_score') return parseAiScoreField(value);
  if (field === 'reusable') return parseReusable(value);
  if (field === 'reusable_reason') return parseReusableReason(value);
  if (field === 'market_scope') return parseOptionId(value, opportunityMarketScopes, 'marketScope', 'Ámbito');
  if (field === 'contract_type') return parseOptionId(value, opportunityContractTypes, 'contractType', 'Tipo de contrato');
  if (field === 'service_type') return parseOptionId(value, opportunityServiceTypes, 'serviceType', 'Tipo de servicio');
  if (field === 'added_value') return parseOptionalMoney(value, 'addedValue', 'Valor añadido');
  if (field === 'services_added_value') return parseOptionalMoney(value, 'servicesAddedValue', 'VA Servicios');
  if (field === 'next_milestone' || field === 'need' || field === 'pep') return parseShortText(value);
  if (field === 'delivery_type') return parseDeliveryType(value);
  if (field === 'initiative_id') return optionalInitiativeId(db, value);
  if (field === 'assigned_user_id') return parseAssignedUserId(db, value);
  if (field === 'number' || field === 'closure_reason') return typeof value === 'string' ? value.trim().slice(0, 160) : '';
  return parseTextField(value, field, FIELD_LIMITS[field]);
}

/**
 * Cross-field rules for the final state of an opportunity.
 * `result` needs an outcome and a resolution date; a non-won outcome needs a loss reason.
 */
function assertOpportunityState({ stage, outcome, resolutionDate, closureReason }) {
  if (stage === RESULT_STAGE) {
    if (!outcome) throw validationError('Selecciona el resultado (Ganada, Perdida o Descartada) para la etapa Resultado.', 'outcome');
    if (!resolutionDate) throw validationError('La etapa Resultado requiere una fecha de resolución.', 'resolutionDate');
    if (outcome !== 'won' && !closureReason) {
      throw validationError('Indica el motivo de pérdida o descarte.', 'closureReason');
    }
    return;
  }
  if (outcome) throw validationError('El resultado solo se registra en la etapa Resultado.', 'outcome');
}

function insertCardEvent(db, { cardId, user, action, detail, createdAt }) {
  const result = db
    .prepare(
      `INSERT INTO card_events (card_id, user_id, user_name, action, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(cardId, user?.id ?? null, user?.name ?? 'Sistema', action, JSON.stringify(detail), createdAt);

  return {
    id: Number(result.lastInsertRowid),
    action,
    detail,
    userName: user?.name ?? 'Sistema',
    createdAt,
  };
}

/** Six-digit prefixed ids; exhausting the number space is a server error, never a wrap. */
function nextEntityId(db, table, prefix) {
  try {
    return nextPrefixedId(db, table, prefix);
  } catch (error) {
    if (error instanceof IdSpaceExhaustedError) throw new HttpError(500, 'id_generation_failed', 'No se pudo generar un identificador único.');
    throw error;
  }
}

function nextOpportunityId(db) {
  return nextEntityId(db, 'opportunities', OPPORTUNITY_ID_PREFIX);
}

function nextInitiativeId(db) {
  return nextEntityId(db, 'initiatives', INITIATIVE_ID_PREFIX);
}

function nextAgreementId(db) {
  return nextEntityId(db, 'framework_agreements', AGREEMENT_ID_PREFIX);
}

function getClientIp(req, config) {
  if (config.trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    if (typeof raw === 'string' && raw.trim() !== '') {
      return raw.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress ?? 'unknown';
}

/** The authenticated user, resolved once per request by handleApi (401 when there is none). */
function requireUser(ctx, req) {
  if (req.authUser) return req.authUser;
  const user = getSessionUser(req, ctx, ctx.now());
  if (!user) throw unauthorizedError();
  req.authUser = user;
  return user;
}

function rejectMethod(res, ...allowed) {
  res.setHeader('allow', allowed.join(', '));
  throw new HttpError(405, 'method_not_allowed', 'Método no permitido.');
}

function setSessionCookie(ctx, res, token) {
  res.setHeader(
    'set-cookie',
    serializeSessionCookie(token, {
      secret: ctx.config.sessionSecret,
      isProduction: ctx.config.isProduction,
    }),
  );
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

// Single version source: package.json, read once at startup.
const APP_VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

function version(res) {
  sendJson(res, 200, { version: APP_VERSION });
}

function health(ctx, res) {
  sendJson(res, 200, { status: 'ok', time: ctx.now().toISOString() });
}

async function register(ctx, req, res) {
  const { db, config } = ctx;

  // Registration is closed unless an invite code is configured.
  if (!config.inviteCode) {
    throw new HttpError(403, 'registration_disabled', 'El registro está deshabilitado.');
  }

  // The invite code is the only gate in front of a public URL, and it is cheap to
  // guess (the scrypt run happens after the code is validated), so failed attempts
  // are throttled per client IP exactly like login attempts.
  const throttleKey = `register|${getClientIp(req, config)}`;
  if (ctx.registerThrottle.isBlocked(throttleKey)) {
    const retryAfter = ctx.registerThrottle.retryAfterSeconds(throttleKey);
    res.setHeader('retry-after', String(retryAfter));
    throw new HttpError(
      429,
      'too_many_attempts',
      `Demasiados intentos fallidos. Vuelve a intentarlo en ${retryAfter} segundos.`,
    );
  }

  const body = await readJson(req);

  const email = parseEmail(body.email);
  const name = parseName(body.name);

  if (!validatePassword(body.password)) {
    if (typeof body.password === 'string' && body.password.length > PASSWORD_MAX_LENGTH) {
      throw validationError(`La contraseña no puede superar los ${PASSWORD_MAX_LENGTH} caracteres.`);
    }
    throw validationError(`La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres.`);
  }

  const providedInvite = typeof body.inviteCode === 'string' ? body.inviteCode.trim() : '';
  if (!timingSafeStringEquals(providedInvite, config.inviteCode)) {
    ctx.registerThrottle.recordFailure(throttleKey);
    throw new HttpError(403, 'invalid_invite_code', 'El código de invitación no es válido.');
  }
  ctx.registerThrottle.clear(throttleKey);

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw new HttpError(409, 'email_taken', 'Ya existe una cuenta con ese email.');
  }

  const passwordHash = await hashPassword(body.password);
  const createdAt = ctx.now().toISOString();
  const userId = randomUUID();

  let role;
  try {
    role = withTransaction(db, () => {
      const countRow = db.prepare('SELECT COUNT(*) AS count FROM users').get();
      // The very first account administers the installation; invited users join as "Miembro".
      const assignedRole = Number(countRow.count) === 0 ? 'admin' : 'member';
      const profileId = assignedRole === 'admin' ? ADMIN_PROFILE_ID : MEMBER_PROFILE_ID;
      db.prepare(
        `INSERT INTO users (id, email, name, password_hash, role, created_at, profile_id, active, must_change_password, updated_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
      ).run(userId, email, name, passwordHash, assignedRole, createdAt, profileId, createdAt, createdAt);
      db.prepare('INSERT INTO entity_events (entity_type, entity_id, user_id, user_name, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('user', userId, userId, name, 'registered', JSON.stringify({ name, email, profileId }), createdAt);
      return assignedRole;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new HttpError(409, 'email_taken', 'Ya existe una cuenta con ese email.');
    }
    throw error;
  }

  const { token } = createSession(db, userId, ctx.now());
  setSessionCookie(ctx, res, token);
  sendJson(res, 201, { user: publicUser(loadAccountUser(db, userId) ?? { id: userId, email, name, role }) });
}

async function login(ctx, req, res) {
  const body = await readJson(req);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (email === '' || password === '') {
    throw new HttpError(400, 'invalid_request', 'El email y la contraseña son obligatorios.');
  }

  const throttleKey = `${getClientIp(req, ctx.config)}|${email}`;
  if (ctx.throttle.isBlocked(throttleKey)) {
    const retryAfter = ctx.throttle.retryAfterSeconds(throttleKey);
    res.setHeader('retry-after', String(retryAfter));
    throw new HttpError(
      429,
      'too_many_attempts',
      `Demasiados intentos fallidos. Vuelve a intentarlo en ${retryAfter} segundos.`,
    );
  }

  const row = ctx.db
    .prepare('SELECT id, email, name, role, password_hash, active FROM users WHERE email = ?')
    .get(email);

  // A dummy scrypt run happens for unknown emails, so timing does not leak existence.
  const passwordMatches = await verifyLoginPassword(password, row?.password_hash ?? null);

  if (!row || !passwordMatches) {
    ctx.throttle.recordFailure(throttleKey);
    throw new HttpError(401, 'invalid_credentials', 'Email o contraseña incorrectos.');
  }

  ctx.throttle.clear(throttleKey);
  // Checked after the password, so the answer never reveals whether a disabled account exists.
  if (Number(row.active) !== 1) {
    throw new HttpError(403, 'account_disabled', 'La cuenta está desactivada. Contacta con un administrador.');
  }
  const { token } = createSession(ctx.db, row.id, ctx.now());
  ctx.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(ctx.now().toISOString(), row.id);
  setSessionCookie(ctx, res, token);
  sendJson(res, 200, { user: publicUser(loadAccountUser(ctx.db, row.id)) });
}

function logout(ctx, req, res) {
  const token = readSessionToken(req, ctx.config.sessionSecret);
  if (token) destroySession(ctx.db, token);
  res.setHeader('set-cookie', clearSessionCookie({ isProduction: ctx.config.isProduction }));
  sendNoContent(res);
}

function me(ctx, req, res) {
  const user = requireUser(ctx, req);
  sendJson(res, 200, { user: publicUser(user) });
}

function sessionActivity(ctx, req, res) {
  requireUser(ctx, req);
  const token = readSessionToken(req, ctx.config.sessionSecret);
  if (!token || !refreshSession(ctx.db, token, ctx.now())) throw unauthorizedError();
  setSessionCookie(ctx, res, token);
  sendNoContent(res);
}

function listOpportunities(ctx, req, res, query) {
  const user = requireUser(ctx, req);
  const archived = query?.get('archived') === '1';
  const rows = ctx.db
    .prepare(
      `${OPPORTUNITY_DISPLAY_SELECT}
        WHERE opportunities.archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
        ORDER BY opportunities.created_at DESC, opportunities.id DESC`,
    )
    .all();
  sendJson(res, 200, { opportunities: rows.filter((row) => isRecordInScope(ctx.db, user, 'opportunities', 'opportunity', row.id)).map((row) => mapOpportunity(row, ctx.db)) });
}

function assertRecordsExist(db, table, ids, field) {
  const find = db.prepare(`SELECT id FROM ${table} WHERE id = ?`);
  for (const id of ids) {
    if (!find.get(id)) throw validationError(`El registro seleccionado en "${field}" no existe.`);
  }
}

function hasAny(body, keys) {
  return keys.some((key) => Object.hasOwn(body, key));
}

function readRelationIds(body, camelKey, snakeKey, field) {
  return parseIdList(Object.hasOwn(body, camelKey) ? body[camelKey] : body[snakeKey], field);
}

/**
 * The source of a "Crear oportunidad" conversion must exist and be active; it is
 * read again inside the create transaction before being completed.
 */
function loadConvertibleInitiative(db, id) {
  const initiative = db.prepare('SELECT id, stage, archived_at FROM initiatives WHERE id = ?').get(id);
  if (!initiative) throw notFoundInitiativeError();
  if (initiative.archived_at) {
    throw new HttpError(409, 'record_archived', 'Restaura la iniciativa antes de crear una oportunidad desde ella.');
  }
  return initiative;
}

/**
 * Creates an opportunity. With `sourceInitiativeId` (POST /api/initiatives/:id/convert) the
 * opportunity is forced to link that initiative with the internal-initiative origin, and the
 * initiative is marked `completed` in the same transaction, so both happen or neither does.
 */
async function createOpportunity(ctx, req, res, rawSourceInitiativeId = null) {
  const user = requireUser(ctx, req);
  const sourceInitiativeId = rawSourceInitiativeId === null ? null : decodeId(rawSourceInitiativeId);
  if (sourceInitiativeId !== null) loadConvertibleInitiative(ctx.db, sourceInitiativeId);
  const body = await readJson(req);
  if (sourceInitiativeId !== null) {
    body.initiativeId = sourceInitiativeId;
    body.origin = INTERNAL_INITIATIVE_ORIGIN;
  }

  const stage = parseStage(body.stage ?? 'prospecting');
  const opportunityType = parseOpportunityType(body.opportunityType);
  const outcome = parseOutcome(body.outcome);
  const resolutionDate = parseOptionalDate(body.resolutionDate, 'resolutionDate');
  const closureReason = parseShortText(body.closureReason, 160);
  assertOpportunityState({ stage, outcome, resolutionDate, closureReason });

  const initiativeId = optionalInitiativeId(ctx.db, body.initiativeId);
  const origin = parseOrigin(body.origin) || (initiativeId ? INTERNAL_INITIATIVE_ORIGIN : '');
  assertOriginInitiative(origin, initiativeId);
  const legacyTowerId = optionalTowerId(ctx.db, body.towerId);
  const relationTowerIds = readRelationIds(body, 'towerIds', 'tower_ids', 'towers');
  const towerIds = relationTowerIds.length > 0 ? relationTowerIds : (legacyTowerId ? [legacyTowerId] : []);
  const lobIds = readRelationIds(body, 'lobIds', 'lob_ids', 'LoBs');
  const serviceIds = readRelationIds(body, 'serviceIds', 'service_ids', 'servicios');
  const links = parseWorkspaceLinks(body.links);
  assertRecordsExist(ctx.db, 'towers', towerIds, 'towers');
  assertRecordsExist(ctx.db, 'lobs', lobIds, 'LoBs');
  assertAssignableServices(ctx, serviceIds);

  const account = typeof body.account === 'string' ? body.account.trim() : '';
  const clientId = optionalId(ctx.db, 'clients', body.clientId, 'cliente');
  const ownerId = optionalId(ctx.db, 'people', body.ownerId, 'responsable');
  const towerId = legacyTowerId || towerIds[0] || null;
  const linkedAccount = clientId ? ctx.db.prepare('SELECT name FROM clients WHERE id = ?').get(clientId)?.name || '' : '';
  const linkedTower = towerId ? ctx.db.prepare('SELECT name FROM towers WHERE id = ?').get(towerId)?.name || '' : '';
  const linkedOwner = ownerId ? ctx.db.prepare('SELECT name FROM people WHERE id = ?').get(ownerId)?.name || '' : '';
  if (!account && !linkedAccount) throw validationError('Este campo es obligatorio', 'account');
  if (!String(body.tower || '').trim() && !linkedTower) throw validationError('Este campo es obligatorio', 'tower');
  if (!String(body.owner || '').trim() && !linkedOwner) throw validationError('Este campo es obligatorio', 'owner');

  const values = {
    title: parseTextField(body.title, 'title', FIELD_LIMITS.title),
    account,
    amount: parseAmount(body.amount),
    stage,
    tower: String(body.tower || '').trim(),
    owner: String(body.owner || '').trim(),
    due: typeof body.due === 'string' ? body.due.trim() : '',
    tags: JSON.stringify(body.tags === undefined ? [] : parseTags(body.tags)),
    number: parseShortText(body.number, 160),
    client_id: clientId,
    tower_id: legacyTowerId,
    owner_id: ownerId,
    bid_manager_id: optionalId(ctx.db, 'people', body.bidManagerId, 'bid manager'),
    qa_percent: parsePercent(body.qaPercent ?? 0),
    closure_reason: closureReason,
    origin,
    probability: parseProbability(body.probability),
    resolution_date: resolutionDate,
    next_milestone: parseShortText(body.nextMilestone),
    next_milestone_date: parseOptionalDate(body.nextMilestoneDate, 'nextMilestoneDate'),
    delivery_type: parseDeliveryType(body.deliveryType),
    next_action_date: parseOptionalDate(body.nextActionDate, 'nextActionDate'),
    delivery_deadline: parseOptionalDate(body.deliveryDeadline, 'deliveryDeadline'),
    start_date: parseOptionalDate(body.startDate, 'startDate'),
    end_date: parseOptionalDate(body.endDate, 'endDate'),
    ai_score: parseAiScoreField(body.aiScore),
    reusable: parseReusable(body.reusable),
    reusable_reason: parseReusableReason(body.reusableReason),
    market_scope: parseOptionId(body.marketScope, opportunityMarketScopes, 'marketScope', 'Ámbito'),
    contract_type: parseOptionId(body.contractType, opportunityContractTypes, 'contractType', 'Tipo de contrato'),
    service_type: parseOptionId(body.serviceType, opportunityServiceTypes, 'serviceType', 'Tipo de servicio'),
    added_value: parseOptionalMoney(body.addedValue, 'addedValue', 'Valor añadido'),
    services_added_value: parseOptionalMoney(body.servicesAddedValue, 'servicesAddedValue', 'VA Servicios'),
    need: parseShortText(body.need, 2000),
    initiative_id: initiativeId,
    outcome,
    pep: parseShortText(body.pep),
    opportunity_type: opportunityType,
    registry_id: parseRegistryId(body.registryId, OPPORTUNITY_REGISTRY_LABEL),
    assigned_user_id: parseAssignedUserId(ctx.db, body.assignedUserId),
  };
  assertOpportunityClient({ opportunityType, clientId: values.client_id });
  // The reason only exists while "Reutilizable" is checked.
  if (!values.reusable) values.reusable_reason = '';
  assertOpportunityFields(values);

  const nowIso = ctx.now().toISOString();
  const insert = ctx.db.prepare(
    `INSERT INTO opportunities
       (id, title, account, amount, stage, tower, owner, due, tags, created_at, updated_at,
        number, client_id, tower_id, owner_id, bid_manager_id, qa_percent, closure_reason,
        origin, probability, resolution_date, next_milestone, next_milestone_date, need,
         initiative_id, outcome, pep, opportunity_type, registry_id, assigned_user_id, next_action_date, delivery_type,
        delivery_deadline, start_date, end_date, ai_score, reusable, reusable_reason,
        market_scope, contract_type, service_type, added_value, services_added_value)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let createdId;
  for (let attempt = 0; ; attempt += 1) {
    try {
      createdId = withTransaction(ctx.db, () => {
        const id = nextOpportunityId(ctx.db);
        insert.run(
          id,
          values.title,
          values.account,
          values.amount,
          values.stage,
          values.tower,
          values.owner,
          values.due,
          values.tags,
          nowIso,
          nowIso,
          values.number,
          values.client_id,
          values.tower_id,
          values.owner_id,
          values.bid_manager_id,
          values.qa_percent,
          values.closure_reason,
          values.origin,
          values.probability,
          values.resolution_date,
          values.next_milestone,
          values.next_milestone_date,
          values.need,
          values.initiative_id,
          values.outcome,
          values.pep,
          values.opportunity_type,
          values.registry_id,
          values.assigned_user_id,
          values.next_action_date,
          values.delivery_type,
          values.delivery_deadline,
          values.start_date,
          values.end_date,
          values.ai_score,
          values.reusable,
          values.reusable_reason,
          values.market_scope,
          values.contract_type,
          values.service_type,
          values.added_value,
          values.services_added_value,
        );
        replaceJoinRows(ctx.db, 'opportunity_towers', 'opportunity_id', id, 'tower_id', towerIds);
        replaceJoinRows(ctx.db, 'opportunity_lobs', 'opportunity_id', id, 'lob_id', lobIds);
        assertRecordInScope(ctx.db, user, 'opportunities', 'opportunity', id);
        replaceJoinRows(ctx.db, 'opportunity_services', 'opportunity_id', id, 'service_id', serviceIds);
        replaceWorkspaceLinks(ctx.db, 'opportunity', id, links, user, nowIso);
        insertCardEvent(ctx.db, {
          cardId: id,
          user,
          action: 'created',
          detail: {},
          createdAt: nowIso,
        });
        appendEntityEvent(ctx.db, {
          type: 'opportunity',
          id,
          user,
          action: 'created',
          detail: sourceInitiativeId === null ? {} : { fromInitiativeId: sourceInitiativeId },
          now: nowIso,
        });
        if (sourceInitiativeId !== null) completeConvertedInitiative(ctx.db, sourceInitiativeId, id, user, nowIso);
        notifyAssignment(ctx.db, { recipientId: values.assigned_user_id, actor: user, entityType: 'opportunity', entityId: id, entityTitle: values.title, now: nowIso });
        return id;
      });
      break;
    } catch (error) {
      if (!isUniqueViolation(error) || attempt >= 4) throw error;
    }
  }

  const row = getOpportunityForDisplay(ctx.db, createdId);
  const payload = { opportunity: mapOpportunity(row, ctx.db) };
  if (sourceInitiativeId !== null) {
    payload.initiative = mapInitiative(getInitiativeForDisplay(ctx.db, sourceInitiativeId), ctx.db, user);
  }
  sendJson(res, 201, payload);
}

/** Marks the source initiative completed and records the conversion in its history. */
function completeConvertedInitiative(db, initiativeId, opportunityId, user, nowIso) {
  const initiative = loadConvertibleInitiative(db, initiativeId);
  if (initiative.stage !== COMPLETED_INITIATIVE_STAGE) {
    db.prepare('UPDATE initiatives SET stage = ?, updated_at = ? WHERE id = ?').run(COMPLETED_INITIATIVE_STAGE, nowIso, initiativeId);
  }
  appendEntityEvent(db, {
    type: 'initiative',
    id: initiativeId,
    user,
    action: 'converted',
    detail: { opportunityId, fields: ['stage'], from: initiative.stage, to: COMPLETED_INITIATIVE_STAGE },
    now: nowIso,
  });
}

async function patchOpportunity(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);

  const existing = ctx.db.prepare('SELECT * FROM opportunities WHERE id = ?').get(id);
  if (!existing) throw notFoundError();
  if (existing.archived_at) throw new HttpError(409, 'record_archived', 'Restaura la oportunidad antes de editarla.');

  const body = await readJson(req);
  ignoreDerivedNextActionDate(ctx.db, 'opportunity', id, body);

  const changes = {};
  const changedFields = [];
  const apiFields = {
    clientId: 'client_id', towerId: 'tower_id', ownerId: 'owner_id', bidManagerId: 'bid_manager_id',
    qaPercent: 'qa_percent', closureReason: 'closure_reason', origin: 'origin', probability: 'probability',
    resolutionDate: 'resolution_date', nextMilestone: 'next_milestone',
    nextMilestoneDate: 'next_milestone_date', need: 'need', initiativeId: 'initiative_id',
    deliveryType: 'delivery_type',
    outcome: 'outcome', pep: 'pep', opportunityType: 'opportunity_type', registryId: 'registry_id',
    assignedUserId: 'assigned_user_id', nextActionDate: 'next_action_date',
    deliveryDeadline: 'delivery_deadline', startDate: 'start_date', endDate: 'end_date', aiScore: 'ai_score',
    reusable: 'reusable', reusableReason: 'reusable_reason', marketScope: 'market_scope',
    contractType: 'contract_type', serviceType: 'service_type', addedValue: 'added_value',
    servicesAddedValue: 'services_added_value',
  };
  for (const apiField of EDITABLE_FIELDS.map((field) => Object.keys(apiFields).find((key) => apiFields[key] === field) || field)) {
    if (!Object.prototype.hasOwnProperty.call(body, apiField)) continue;
    const field = apiFields[apiField] || apiField;
    // Re-sending the current link is a no-op, even if that initiative was archived later.
    if (field === 'initiative_id' && existing.initiative_id && body[apiField] === existing.initiative_id) continue;
    const nextValue = normalizeFieldValue(ctx.db, field, body[apiField]);
    if (nextValue === existing[field]) continue;
    changes[field] = nextValue;
    changedFields.push(field);
  }

  // Only a change to origin or link triggers the rule, so untouched legacy rows stay editable.
  if (changedFields.includes('origin') || changedFields.includes('initiative_id')) {
    assertOriginInitiative(
      changes.origin ?? existing.origin,
      Object.hasOwn(changes, 'initiative_id') ? changes.initiative_id : existing.initiative_id,
    );
  }

  // Only a change to type or client triggers the rule, so untouched legacy rows stay editable.
  if (changedFields.includes('opportunity_type') || changedFields.includes('client_id')) {
    assertOpportunityClient({
      opportunityType: changes.opportunity_type ?? existing.opportunity_type,
      clientId: Object.hasOwn(changes, 'client_id') ? changes.client_id : existing.client_id,
    });
  }

  // Leaving the Resultado stage clears the outcome; a result requires one.
  const finalStage = changes.stage ?? existing.stage;
  let finalOutcome = changes.outcome ?? existing.outcome;
  if (finalStage !== RESULT_STAGE && finalOutcome) {
    changes.outcome = '';
    if (!changedFields.includes('outcome')) changedFields.push('outcome');
    finalOutcome = '';
  }
  assertOpportunityState({
    stage: finalStage,
    outcome: finalOutcome,
    resolutionDate: changes.resolution_date ?? existing.resolution_date,
    closureReason: changes.closure_reason ?? existing.closure_reason,
  });

  // Unchecking "Reutilizable" clears its reason; a reason sent for a non-reusable record is dropped.
  const finalValue = (field) => (Object.hasOwn(changes, field) ? changes[field] : existing[field]);
  if (!finalValue('reusable')) {
    const reasonIndex = changedFields.indexOf('reusable_reason');
    if (existing.reusable_reason) {
      changes.reusable_reason = '';
      if (reasonIndex === -1) changedFields.push('reusable_reason');
    } else if (reasonIndex !== -1) {
      delete changes.reusable_reason;
      changedFields.splice(reasonIndex, 1);
    }
  }
  // Only a change to a dated, scored, reusable or valued field re-checks those rules.
  if (changedFields.some((field) => OPPORTUNITY_FIELD_RULE_COLUMNS.has(field))) {
    assertOpportunityFields(Object.fromEntries([...OPPORTUNITY_FIELD_RULE_COLUMNS].map((field) => [field, finalValue(field)])));
  }

  const hasTowerIds = hasAny(body, ['towerIds', 'tower_ids']);
  const hasLobIds = hasAny(body, ['lobIds', 'lob_ids']);
  const hasServiceIds = hasAny(body, ['serviceIds', 'service_ids']);
  const hasLinks = Object.hasOwn(body, 'links');
  const towerIds = hasTowerIds ? readRelationIds(body, 'towerIds', 'tower_ids', 'towers') : null;
  const lobIds = hasLobIds ? readRelationIds(body, 'lobIds', 'lob_ids', 'LoBs') : null;
  const serviceIds = hasServiceIds ? readRelationIds(body, 'serviceIds', 'service_ids', 'servicios') : null;
  const links = hasLinks ? parseWorkspaceLinks(body.links) : null;
  if (towerIds) assertRecordsExist(ctx.db, 'towers', towerIds, 'towers');
  if (lobIds) assertRecordsExist(ctx.db, 'lobs', lobIds, 'LoBs');
  if (serviceIds) assertAssignableServices(ctx, serviceIds, linkedServiceIds(ctx.db, 'opportunity_services', 'opportunity_id', id));
  if (changedFields.includes('client_id') || changedFields.includes('account')) {
    const nextClientId = Object.hasOwn(changes, 'client_id') ? changes.client_id : existing.client_id;
    const nextAccount = Object.hasOwn(changes, 'account') ? changes.account : existing.account;
    if (!nextClientId && !String(nextAccount || '').trim()) throw validationError('Este campo es obligatorio', 'account');
  }
  if (changedFields.includes('tower') || changedFields.includes('tower_id') || hasTowerIds) {
    const storedTowerIds = hasTowerIds ? towerIds : ctx.db.prepare('SELECT tower_id FROM opportunity_towers WHERE opportunity_id = ?').all(id).map((row) => row.tower_id);
    const nextTower = Object.hasOwn(changes, 'tower') ? changes.tower : existing.tower;
    const nextTowerId = Object.hasOwn(changes, 'tower_id') ? changes.tower_id : existing.tower_id;
    if (!String(nextTower || '').trim() && !nextTowerId && storedTowerIds.length === 0) throw validationError('Este campo es obligatorio', 'tower');
  }
  if (changedFields.includes('owner') || changedFields.includes('owner_id')) {
    const nextOwner = Object.hasOwn(changes, 'owner') ? changes.owner : existing.owner;
    const nextOwnerId = Object.hasOwn(changes, 'owner_id') ? changes.owner_id : existing.owner_id;
    if (!String(nextOwner || '').trim() && !nextOwnerId) throw validationError('Este campo es obligatorio', 'owner');
  }

  const relationFields = [
    ...(hasTowerIds ? ['towers'] : []),
    ...(hasLobIds ? ['lobs'] : []),
    ...(hasServiceIds ? ['services'] : []),
    ...(hasLinks ? ['links'] : []),
  ];

  // Nothing actually changed: return the row untouched and write no event.
  if (changedFields.length === 0 && relationFields.length === 0) {
    sendJson(res, 200, { opportunity: mapOpportunity(getOpportunityForDisplay(ctx.db, id), ctx.db), events: [] });
    return;
  }

  const stageChanged = changedFields.includes('stage');
  const columnFields = changedFields.filter((field) => field !== 'stage');
  const nowIso = ctx.now().toISOString();

  const events = [];
  // The row update, its relation rows, and its history entries are one atomic unit.
  withTransaction(ctx.db, () => {
    if (changedFields.length > 0) {
      const assignments = changedFields.map((field) => `${field} = ?`).join(', ');
      ctx.db
        .prepare(`UPDATE opportunities SET ${assignments}, updated_at = ? WHERE id = ?`)
        .run(...changedFields.map((field) => changes[field]), nowIso, id);
    } else {
      ctx.db.prepare('UPDATE opportunities SET updated_at = ? WHERE id = ?').run(nowIso, id);
    }

    if (hasTowerIds) replaceJoinRows(ctx.db, 'opportunity_towers', 'opportunity_id', id, 'tower_id', towerIds);
    if (hasLobIds) replaceJoinRows(ctx.db, 'opportunity_lobs', 'opportunity_id', id, 'lob_id', lobIds);
    assertRecordInScope(ctx.db, user, 'opportunities', 'opportunity', id);
    if (hasServiceIds) replaceJoinRows(ctx.db, 'opportunity_services', 'opportunity_id', id, 'service_id', serviceIds);
    if (hasLinks) replaceWorkspaceLinks(ctx.db, 'opportunity', id, links, user, nowIso);

    if (stageChanged) {
      events.push(
        insertCardEvent(ctx.db, {
          cardId: id,
          user,
          action: 'moved',
          detail: { from: existing.stage, to: changes.stage },
          createdAt: nowIso,
        }),
      );
    }
    if (columnFields.length > 0 || relationFields.length > 0) {
      events.push(
        insertCardEvent(ctx.db, {
          cardId: id,
          user,
          action: 'updated',
          detail: {
            fields: [...columnFields, ...relationFields],
            oldValues: Object.fromEntries(columnFields.map((field) => [field, existing[field]])),
            newValues: Object.fromEntries(columnFields.map((field) => [field, changes[field]])),
          },
          createdAt: nowIso,
        }),
      );
    }
    appendEntityEvent(ctx.db, {
      type: 'opportunity',
      id,
      user,
      action: 'updated',
      detail: {
        fields: [...changedFields, ...relationFields],
        oldValues: Object.fromEntries(changedFields.map((field) => [field, existing[field]])),
        newValues: Object.fromEntries(changedFields.map((field) => [field, changes[field]])),
      },
      now: nowIso,
    });
    if (changedFields.includes('assigned_user_id')) {
      notifyAssignment(ctx.db, {
        recipientId: changes.assigned_user_id, actor: user, entityType: 'opportunity', entityId: id, entityTitle: changes.title ?? existing.title, now: nowIso,
      });
    }
  });

  const updated = getOpportunityForDisplay(ctx.db, id);
  sendJson(res, 200, { opportunity: mapOpportunity(updated, ctx.db), events });
}

function setOpportunityArchive(ctx, req, res, rawId, archived) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const nowIso = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT id FROM opportunities WHERE id = ?').get(id);
    if (!existing) throw notFoundError();
    ctx.db
      .prepare('UPDATE opportunities SET archived_at = ?, archived_by_id = ?, archived_by_name = ?, updated_at = ? WHERE id = ?')
      .run(archived ? nowIso : null, archived ? user.id : null, archived ? user.name : '', nowIso, id);
    appendEntityEvent(ctx.db, { type: 'opportunity', id, user, action: archived ? 'archived' : 'restored', now: nowIso });
  });
  sendJson(res, 200, { opportunity: mapOpportunity(getOpportunityForDisplay(ctx.db, id), ctx.db) });
}

const MASTER_CONFIG = {
  clients: { table: 'clients', plural: 'clients', fields: ['name', 'sector'] },
  towers: { table: 'towers', plural: 'towers', fields: ['name'] },
  people: { table: 'people', plural: 'people', fields: ['name', 'email'] },
  services: { table: 'services', plural: 'services', fields: ['name', 'description'] },
  lobs: { table: 'lobs', plural: 'lobs', fields: ['name', 'description'] },
};

function listMaster(ctx, req, res, kind, query) {
  requireUser(ctx, req);
  const { table } = MASTER_CONFIG[kind];
  let rows;
  if (kind === 'towers') {
    rows = ctx.db.prepare(`SELECT towers.*, people.name AS responsible_name, lobs.name AS lob_name FROM towers LEFT JOIN people ON people.id = towers.responsible_id LEFT JOIN lobs ON lobs.id = towers.lob_id ORDER BY towers.name COLLATE NOCASE`).all();
  } else if (kind === 'services') {
    // `?year=` narrows the catalog to one fiscal year; without it every year is listed, newest first.
    const rawYear = query?.get('year');
    rows = rawYear
      ? ctx.db.prepare('SELECT * FROM services WHERE year = ? ORDER BY status ASC, name COLLATE NOCASE').all(parseServiceYear(rawYear))
      : ctx.db.prepare('SELECT * FROM services ORDER BY year DESC, status ASC, name COLLATE NOCASE').all();
  } else {
    rows = ctx.db.prepare(`SELECT * FROM ${table} ORDER BY status ASC, name COLLATE NOCASE`).all();
  }
  const linksById = kind === 'services' ? loadWorkspaceLinksByEntity(ctx.db, SERVICE_ENTITY_TYPE) : new Map();
  sendJson(res, 200, { records: rows.map((row) => mapMaster(row, kind, linksById.get(row.id) || [])) });
}

// ---------------------------------------------------------------------------
// Service fiscal years ("ejercicios")
// ---------------------------------------------------------------------------

const MIN_SERVICE_YEAR = 2000;
const MAX_SERVICE_YEAR = 2100;

/** Accepts an integer or a numeric string; years outside 2000–2100 are rejected. */
function parseServiceYear(value) {
  const year = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(year) || year < MIN_SERVICE_YEAR || year > MAX_SERVICE_YEAR) {
    throw validationError(`El ejercicio debe ser un año entre ${MIN_SERVICE_YEAR} y ${MAX_SERVICE_YEAR}.`, 'year');
  }
  return year;
}

function serviceYearExists(db, year) {
  return Boolean(db.prepare('SELECT year FROM service_years WHERE year = ?').get(year));
}

/** A service always belongs to an existing year; omitted on create, it defaults to the current year. */
function resolveServiceYear(ctx, value, { required = false } = {}) {
  const missing = value === undefined || value === null || value === '';
  if (missing && required) throw validationError('Selecciona el ejercicio del servicio.');
  const year = missing ? currentServiceYear(ctx) : parseServiceYear(value);
  if (!serviceYearExists(ctx.db, year)) {
    throw validationError(`El ejercicio ${year} no existe. Créalo en Datos maestros > Servicios.`);
  }
  return year;
}

const SERVICE_YEAR_SELECT = `SELECT y.year, y.created_at, COUNT(s.id) AS service_count,
    COALESCE(SUM(CASE WHEN s.status = 'active' THEN 1 ELSE 0 END), 0) AS active_count
    FROM service_years y LEFT JOIN services s ON s.year = y.year`;

function getServiceYear(db, year) {
  return db.prepare(`${SERVICE_YEAR_SELECT} WHERE y.year = ? GROUP BY y.year`).get(year);
}

function mapServiceYear(row) {
  return {
    year: row.year,
    createdAt: row.created_at,
    serviceCount: Number(row.service_count),
    activeServiceCount: Number(row.active_count),
  };
}

function notFoundServiceYearError(year) {
  return new HttpError(404, 'not_found', `El ejercicio ${year} no existe.`);
}

function listServiceYears(ctx, req, res) {
  requireUser(ctx, req);
  const rows = ctx.db.prepare(`${SERVICE_YEAR_SELECT} GROUP BY y.year ORDER BY y.year`).all();
  sendJson(res, 200, { currentYear: currentServiceYear(ctx), years: rows.map(mapServiceYear) });
}

/**
 * Copies every ACTIVE service of `sourceYear` into `targetYear` as new records (new ids, same
 * name and description, active). Names already present in the target year are skipped.
 */
function copyServicesBetweenYears(db, { sourceYear, targetYear, user, now }) {
  if (sourceYear === targetYear) throw validationError('El ejercicio de origen debe ser distinto del de destino.');
  if (!serviceYearExists(db, sourceYear)) throw notFoundServiceYearError(sourceYear);
  const sources = db
    .prepare("SELECT id, name, description FROM services WHERE year = ? AND status = 'active' ORDER BY name COLLATE NOCASE")
    .all(sourceYear);
  const taken = db.prepare('SELECT id FROM services WHERE year = ? AND name = ? COLLATE NOCASE');
  const insert = db.prepare(
    'INSERT INTO services (id, name, description, status, year, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  let created = 0;
  for (const source of sources) {
    if (taken.get(targetYear, source.name)) continue;
    const id = randomUUID();
    insert.run(id, source.name, source.description, 'active', targetYear, now, now);
    appendEntityEvent(db, { type: 'services', id, user, action: 'created', detail: { copiedFrom: source.id, year: sourceYear }, now });
    created += 1;
  }
  return { created, skipped: sources.length - created };
}

/** Creates a year; with `copyFromYear` it also copies that year's active services atomically. */
async function createServiceYear(ctx, req, res) {
  const user = requireUser(ctx, req);
  const body = await readJson(req);
  const year = parseServiceYear(body.year);
  const hasSource = body.copyFromYear !== undefined && body.copyFromYear !== null && body.copyFromYear !== '';
  const sourceYear = hasSource ? parseServiceYear(body.copyFromYear) : null;
  const now = ctx.now().toISOString();
  const copy = withTransaction(ctx.db, () => {
    if (serviceYearExists(ctx.db, year)) throw new HttpError(409, 'duplicate_record', `El ejercicio ${year} ya existe.`);
    ctx.db.prepare('INSERT INTO service_years (year, created_at) VALUES (?, ?)').run(year, now);
    return hasSource ? copyServicesBetweenYears(ctx.db, { sourceYear, targetYear: year, user, now }) : { created: 0, skipped: 0 };
  });
  sendJson(res, 201, { year: mapServiceYear(getServiceYear(ctx.db, year)), ...copy });
}

async function copyServiceYear(ctx, req, res, rawYear, rawSourceYear) {
  const user = requireUser(ctx, req);
  const targetYear = parseServiceYear(decodeId(rawYear));
  const sourceYear = parseServiceYear(decodeId(rawSourceYear));
  const now = ctx.now().toISOString();
  const copy = withTransaction(ctx.db, () => {
    if (!serviceYearExists(ctx.db, targetYear)) throw notFoundServiceYearError(targetYear);
    return copyServicesBetweenYears(ctx.db, { sourceYear, targetYear, user, now });
  });
  sendJson(res, 200, { year: mapServiceYear(getServiceYear(ctx.db, targetYear)), ...copy });
}

/** A year is physically deleted only while it has no services (active or not). */
function deleteServiceYear(ctx, req, res, rawYear) {
  requireUser(ctx, req);
  const year = parseServiceYear(decodeId(rawYear));
  withTransaction(ctx.db, () => {
    if (!serviceYearExists(ctx.db, year)) throw notFoundServiceYearError(year);
    const count = Number(ctx.db.prepare('SELECT COUNT(*) AS count FROM services WHERE year = ?').get(year).count);
    if (count > 0) {
      throw new HttpError(
        409,
        'service_year_in_use',
        `No se puede eliminar el ejercicio ${year}: tiene ${count} ${count === 1 ? 'servicio' : 'servicios'}. Elimínalos antes.`,
      );
    }
    ctx.db.prepare('DELETE FROM service_years WHERE year = ?').run(year);
  });
  sendJson(res, 200, { deleted: true });
}

function getMasterRow(db, kind, id) {
  if (kind === 'towers') {
    return db.prepare('SELECT towers.*, people.name AS responsible_name, lobs.name AS lob_name FROM towers LEFT JOIN people ON people.id = towers.responsible_id LEFT JOIN lobs ON lobs.id = towers.lob_id WHERE towers.id = ?').get(id);
  }
  return db.prepare(`SELECT * FROM ${MASTER_CONFIG[kind].table} WHERE id = ?`).get(id);
}

/** LoB deactivation is blocked while a Tower, Opportunity or Initiative still references it. */
function assertLobUnreferenced(db, id) {
  const tower = db.prepare('SELECT id FROM towers WHERE lob_id = ? LIMIT 1').get(id);
  const opportunity = db.prepare('SELECT opportunity_id FROM opportunity_lobs WHERE lob_id = ? LIMIT 1').get(id);
  const initiative = db.prepare('SELECT initiative_id FROM initiative_lobs WHERE lob_id = ? LIMIT 1').get(id);
  if (tower || opportunity || initiative) {
    throw new HttpError(409, 'lob_in_use', 'No se puede desactivar esta LoB porque está vinculada a towers, oportunidades o iniciativas.');
  }
}

async function mutateMaster(ctx, req, res, kind, rawId = null) {
  const user = requireUser(ctx, req);
  const { table, plural, fields } = MASTER_CONFIG[kind];
  const body = req.method === 'DELETE' ? {} : await readJson(req);
  const now = ctx.now().toISOString();
  let row;
  // Service names are unique per fiscal year; every other catalog is unique globally.
  const nameTaken = (name, ignoreId = null, year = null) => {
    const found = year === null
      ? ctx.db.prepare(`SELECT id FROM ${table} WHERE name = ? COLLATE NOCASE`).get(name)
      : ctx.db.prepare(`SELECT id FROM ${table} WHERE name = ? COLLATE NOCASE AND year = ?`).get(name, year);
    return Boolean(found && found.id !== ignoreId);
  };
  const duplicateError = (year) => new HttpError(
    409,
    'duplicate_record',
    year === null ? 'Ya existe un registro con ese nombre.' : `Ya existe un servicio con ese nombre en el ejercicio ${year}.`,
    'name',
  );
  if (req.method === 'POST') {
    const values = fields.map((field) => {
      if (field === 'name') return parseTextField(body[field], field, 120);
      return typeof body[field] === 'string' ? body[field].trim().slice(0, 240) : '';
    });
    const year = kind === 'services' ? resolveServiceYear(ctx, body.year) : null;
    const links = kind === 'services' ? parseWorkspaceLinks(body.links) : [];
    if (nameTaken(values[0], null, year)) throw duplicateError(year);
    const extraColumns = [];
    const extraValues = [];
    if (kind === 'services') {
      extraColumns.push('year');
      extraValues.push(year);
    }
    if (kind === 'towers') {
      const responsibleId = optionalId(ctx.db, 'people', body.responsibleId, 'responsable');
      if (!responsibleId) throw validationError('Selecciona un responsable para la tower.', 'responsibleId');
      extraColumns.push('responsible_id', 'lob_id');
      extraValues.push(responsibleId, optionalId(ctx.db, 'lobs', body.lobId, 'LoB'));
    }
    const id = randomUUID();
    const columns = ['id', ...fields, ...extraColumns, 'status', 'created_at', 'updated_at'];
    withTransaction(ctx.db, () => {
      ctx.db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(id, ...values, ...extraValues, 'active', now, now);
      if (kind === 'services') replaceWorkspaceLinks(ctx.db, SERVICE_ENTITY_TYPE, id, links, user, now);
      appendEntityEvent(ctx.db, { type: kind, id, user, action: 'created', now });
    });
    row = getMasterRow(ctx.db, kind, id);
  } else {
    const id = decodeId(rawId);
    const current = ctx.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
    if (!current) throw new HttpError(404, 'not_found', 'El registro no existe.');
    // DELETE is a real, relation-guarded delete. Deactivation stays a PATCH with `active: false`.
    if (req.method === 'DELETE') {
      deleteMaster(ctx, res, kind, id);
      return;
    } else {
      const changes = [];
      const hasYear = kind === 'services' && Object.hasOwn(body, 'year');
      const year = kind !== 'services' ? null : (hasYear ? resolveServiceYear(ctx, body.year, { required: true }) : current.year);
      if (hasYear && year !== current.year) {
        // Moving a service to another year re-checks its (possibly unchanged) name there.
        const finalName = Object.hasOwn(body, 'name') ? parseTextField(body.name, 'name', 120) : current.name;
        if (nameTaken(finalName, id, year)) throw duplicateError(year);
        changes.push(['year', year]);
      }
      for (const field of fields) {
        if (!Object.hasOwn(body, field)) continue;
        if (field === 'name') {
          const name = parseTextField(body[field], field, 120);
          if (nameTaken(name, id, year)) throw duplicateError(year);
          changes.push([field, name]);
        } else {
          changes.push([field, String(body[field] ?? '').trim().slice(0, 240)]);
        }
      }
      if (kind === 'towers') {
        if (Object.hasOwn(body, 'active')) throw validationError('Las towers no tienen estado activo o inactivo.');
        if (Object.hasOwn(body, 'responsibleId')) {
          const responsibleId = optionalId(ctx.db, 'people', body.responsibleId, 'responsable');
          if (!responsibleId) throw validationError('Selecciona un responsable para la tower.', 'responsibleId');
          changes.push(['responsible_id', responsibleId]);
        }
        if (Object.hasOwn(body, 'lobId')) changes.push(['lob_id', optionalId(ctx.db, 'lobs', body.lobId, 'LoB')]);
      } else if (Object.hasOwn(body, 'active')) {
        if (kind === 'lobs' && body.active === false) assertLobUnreferenced(ctx.db, id);
        changes.push(['status', body.active ? 'active' : 'inactive']);
      }
      // Services also own Workspace links: replaced only when the body carries them and they differ.
      const nextLinks = kind === 'services' && Object.hasOwn(body, 'links') ? parseWorkspaceLinks(body.links) : null;
      const linksChanged = nextLinks !== null && !sameWorkspaceLinks(nextLinks, loadWorkspaceLinks(ctx.db, SERVICE_ENTITY_TYPE, id));
      if (!changes.length && !linksChanged) {
        const mapped = mapMaster(getMasterRow(ctx.db, kind, id), kind, masterLinks(ctx.db, kind, id));
        sendJson(res, 200, kind === 'towers' ? { record: mapped } : { [plural.slice(0, -1)]: mapped });
        return;
      }
      withTransaction(ctx.db, () => {
        ctx.db.prepare(`UPDATE ${table} SET ${changes.map(([field]) => `${field} = ?, `).join('')}updated_at = ? WHERE id = ?`).run(...changes.map(([, value]) => value), now, id);
        if (linksChanged) replaceWorkspaceLinks(ctx.db, SERVICE_ENTITY_TYPE, id, nextLinks, user, now);
        const changedFields = [...changes.map(([field]) => field), ...(linksChanged ? ['links'] : [])];
        appendEntityEvent(ctx.db, { type: kind, id, user, action: changes.some(([field]) => field === 'status') ? 'status_changed' : 'updated', detail: { fields: changedFields }, now });
      });
    }
    row = getMasterRow(ctx.db, kind, id);
  }
  sendJson(res, req.method === 'POST' ? 201 : 200, { record: mapMaster(row, kind, masterLinks(ctx.db, kind, row.id)) });
}

/** Workspace links of a master record (only services have them). */
function masterLinks(db, kind, id) {
  return kind === 'services' ? loadWorkspaceLinks(db, SERVICE_ENTITY_TYPE, id) : [];
}

const INITIATIVE_DISPLAY_SELECT = `SELECT initiatives.*, clients.name AS client_name, assigned_users.name AS assigned_user_name
    FROM initiatives LEFT JOIN clients ON clients.id = initiatives.client_id
    LEFT JOIN users AS assigned_users ON assigned_users.id = initiatives.assigned_user_id`;

function getInitiativeForDisplay(db, id) {
  return db.prepare(`${INITIATIVE_DISPLAY_SELECT} WHERE initiatives.id = ?`).get(id);
}

function listInitiatives(ctx, req, res, query) {
  const user = requireUser(ctx, req);
  const archived = query?.get('archived') === '1';
  const rows = ctx.db
    .prepare(
      `${INITIATIVE_DISPLAY_SELECT}
        WHERE initiatives.archived_at IS ${archived ? 'NOT NULL' : 'NULL'}
        ORDER BY initiatives.created_at DESC, initiatives.id DESC`,
    )
    .all();
  sendJson(res, 200, { initiatives: rows.filter((row) => isRecordInScope(ctx.db, user, 'initiatives', 'initiative', row.id)).map((row) => mapInitiative(row, ctx.db, user)) });
}

function notFoundInitiativeError() {
  return new HttpError(404, 'not_found', 'La iniciativa no existe.');
}

async function mutateInitiative(ctx, req, res, rawId = null) {
  const user = requireUser(ctx, req);
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  const serviceIds = parseIdList(body.serviceIds ?? body.service_ids, 'servicios');
  const links = parseWorkspaceLinks(body.links);
  const hasServiceIds = Object.hasOwn(body, 'serviceIds') || Object.hasOwn(body, 'service_ids');
  const hasLinks = Object.hasOwn(body, 'links');
  const hasLobIds = hasAny(body, ['lobIds', 'lob_ids']);
  const hasTowerIds = hasAny(body, ['towerIds', 'tower_ids']);
  const lobIds = readRelationIds(body, 'lobIds', 'lob_ids', 'LoBs');
  const towerIds = readRelationIds(body, 'towerIds', 'tower_ids', 'towers');
  assertRecordsExist(ctx.db, 'lobs', lobIds, 'LoBs');
  assertRecordsExist(ctx.db, 'towers', towerIds, 'towers');
  const currentServiceIds = rawId === null ? [] : linkedServiceIds(ctx.db, 'initiative_services', 'initiative_id', decodeId(rawId));
  assertAssignableServices(ctx, serviceIds, currentServiceIds);
  let id;
  if (req.method === 'POST') {
    const fields = {
      title: parseTextField(body.title, 'title', 160),
      category: parseInitiativeCategory(body.category),
      client_id: optionalId(ctx.db, 'clients', body.clientId, 'cliente'),
      priority: parseInitiativePriority(body.priority),
      next_action: parseShortText(body.nextAction),
      next_action_date: parseOptionalDate(body.nextActionDate, 'nextActionDate'),
      description: parseShortText(body.description, 2000),
      operational_status: parseInitiativeStatus(body.operationalStatus),
      stage: parseInitiativeStage(body.stage),
      delivery_type: parseDeliveryType(body.deliveryType),
      assigned_user_id: parseAssignedUserId(ctx.db, body.assignedUserId),
    };
    const columns = ['id', ...Object.keys(fields), 'created_at', 'updated_at'];
    const insert = ctx.db.prepare(`INSERT INTO initiatives (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
    let createdId;
    for (let attempt = 0; ; attempt += 1) {
      try {
        createdId = withTransaction(ctx.db, () => {
          const nextId = nextInitiativeId(ctx.db);
          insert.run(nextId, ...Object.values(fields), now, now);
          replaceJoinRows(ctx.db, 'initiative_services', 'initiative_id', nextId, 'service_id', serviceIds);
          replaceJoinRows(ctx.db, 'initiative_lobs', 'initiative_id', nextId, 'lob_id', lobIds);
          replaceJoinRows(ctx.db, 'initiative_towers', 'initiative_id', nextId, 'tower_id', towerIds);
          assertRecordInScope(ctx.db, user, 'initiatives', 'initiative', nextId);
          replaceWorkspaceLinks(ctx.db, 'initiative', nextId, links, user, now);
          appendEntityEvent(ctx.db, { type: 'initiative', id: nextId, user, action: 'created', now });
          notifyAssignment(ctx.db, { recipientId: fields.assigned_user_id, actor: user, entityType: 'initiative', entityId: nextId, entityTitle: fields.title, now });
          return nextId;
        });
        break;
      } catch (error) {
        if (!isUniqueViolation(error) || attempt >= 4) throw error;
      }
    }
    id = createdId;
  } else {
    id = decodeId(rawId);
    const existing = ctx.db.prepare('SELECT * FROM initiatives WHERE id = ?').get(id);
    if (!existing) throw notFoundInitiativeError();
    if (existing.archived_at) {
      throw new HttpError(409, 'record_archived', 'Restaura la iniciativa antes de editarla.');
    }
    ignoreDerivedNextActionDate(ctx.db, 'initiative', id, body);
    const parsers = {
      title: (value) => parseTextField(value, 'title', 160),
      category: parseInitiativeCategory,
      clientId: (value) => optionalId(ctx.db, 'clients', value, 'cliente'),
      priority: parseInitiativePriority,
      nextAction: parseShortText,
      nextActionDate: (value) => parseOptionalDate(value, 'nextActionDate'),
      description: (value) => parseShortText(value, 2000),
      operationalStatus: parseInitiativeStatus,
      stage: parseInitiativeStage,
      assignedUserId: (value) => parseAssignedUserId(ctx.db, value),
      deliveryType: parseDeliveryType,
    };
    const columns = {
      title: 'title', category: 'category', clientId: 'client_id', priority: 'priority',
      nextAction: 'next_action', nextActionDate: 'next_action_date', description: 'description',
      operationalStatus: 'operational_status', stage: 'stage', assignedUserId: 'assigned_user_id',
      deliveryType: 'delivery_type',
    };
    const fields = {};
    for (const [apiField, column] of Object.entries(columns)) {
      if (!Object.hasOwn(body, apiField)) continue;
      const value = parsers[apiField](body[apiField]);
      if (value !== existing[column]) fields[column] = value;
    }
    const changedFields = Object.keys(fields);
    // The row update, its relations, its history entry and any assignment notification are one unit.
    withTransaction(ctx.db, () => {
      if (changedFields.length > 0) {
        const assignments = changedFields.map((field) => `${field} = ?`).join(', ');
        ctx.db.prepare(`UPDATE initiatives SET ${assignments}, updated_at = ? WHERE id = ?`).run(...Object.values(fields), now, id);
      }
      if (hasServiceIds) replaceJoinRows(ctx.db, 'initiative_services', 'initiative_id', id, 'service_id', serviceIds);
      if (hasLobIds) replaceJoinRows(ctx.db, 'initiative_lobs', 'initiative_id', id, 'lob_id', lobIds);
      if (hasTowerIds) replaceJoinRows(ctx.db, 'initiative_towers', 'initiative_id', id, 'tower_id', towerIds);
      assertRecordInScope(ctx.db, user, 'initiatives', 'initiative', id);
      if (hasLinks) replaceWorkspaceLinks(ctx.db, 'initiative', id, links, user, now);
      if (changedFields.length > 0 || hasServiceIds || hasLobIds || hasTowerIds || hasLinks) {
        appendEntityEvent(ctx.db, {
          type: 'initiative',
          id,
          user,
          action: 'updated',
          detail: {
            fields: [
              ...changedFields,
              ...(hasServiceIds ? ['services'] : []),
              ...(hasLobIds ? ['lobs'] : []),
              ...(hasTowerIds ? ['towers'] : []),
              ...(hasLinks ? ['links'] : []),
            ],
            oldValues: Object.fromEntries(changedFields.map((field) => [field, existing[field]])),
            newValues: Object.fromEntries(Object.entries(fields)),
          },
          now,
        });
      }
      if (Object.hasOwn(fields, 'assigned_user_id')) {
        notifyAssignment(ctx.db, { recipientId: fields.assigned_user_id, actor: user, entityType: 'initiative', entityId: id, entityTitle: fields.title ?? existing.title, now });
      }
    });
  }
  sendJson(res, req.method === 'POST' ? 201 : 200, { initiative: mapInitiative(getInitiativeForDisplay(ctx.db, id), ctx.db, user) });
}

function setInitiativeArchive(ctx, req, res, rawId, archived) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const nowIso = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    if (!ctx.db.prepare('SELECT id FROM initiatives WHERE id = ?').get(id)) throw notFoundInitiativeError();
    ctx.db
      .prepare('UPDATE initiatives SET archived_at = ?, archived_by_id = ?, archived_by_name = ?, updated_at = ? WHERE id = ?')
      .run(archived ? nowIso : null, archived ? user.id : null, archived ? user.name : '', nowIso, id);
    appendEntityEvent(ctx.db, { type: 'initiative', id, user, action: archived ? 'archived' : 'restored', now: nowIso });
  });
  sendJson(res, 200, { initiative: mapInitiative(getInitiativeForDisplay(ctx.db, id), ctx.db, user) });
}

function unlinkInitiativeOpportunity(ctx, req, res, rawInitiativeId, rawOpportunityId) {
  const user = requireUser(ctx, req);
  const initiativeId = decodeId(rawInitiativeId);
  const opportunityId = decodeId(rawOpportunityId);
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    const linked = ctx.db.prepare('SELECT id FROM opportunities WHERE id = ? AND initiative_id = ?').get(opportunityId, initiativeId);
    if (!linked) throw new HttpError(404, 'not_found', 'La oportunidad no está vinculada a esta iniciativa.');
    // Detaching changes only the relationship; archived opportunities are intentionally allowed.
    ctx.db.prepare('UPDATE opportunities SET initiative_id = NULL WHERE id = ? AND initiative_id = ?').run(opportunityId, initiativeId);
    appendEntityEvent(ctx.db, {
      type: 'initiative',
      id: initiativeId,
      user,
      action: 'opportunity_unlinked',
      detail: { opportunityId },
      now,
    });
  });
  const opportunity = getOpportunityForDisplay(ctx.db, opportunityId);
  sendJson(res, 200, {
    initiative: mapInitiative(getInitiativeForDisplay(ctx.db, initiativeId), ctx.db, user),
    opportunity: mapOpportunity(opportunity, ctx.db),
  });
}

const AGREEMENT_DISPLAY_SELECT = `SELECT framework_agreements.*, assigned_users.name AS assigned_user_name
    FROM framework_agreements LEFT JOIN users AS assigned_users ON assigned_users.id = framework_agreements.assigned_user_id`;

function listAgreements(ctx, req, res) {
  const user = requireUser(ctx, req);
  const rows = ctx.db.prepare(`${AGREEMENT_DISPLAY_SELECT} ORDER BY framework_agreements.created_at DESC`).all();
  sendJson(res, 200, { agreements: rows.filter((row) => isRecordInScope(ctx.db, user, 'agreements', 'agreement', row.id)).map((row) => mapAgreement(row, ctx.db)) });
}

function getAgreementForDisplay(db, id) {
  return mapAgreement(db.prepare(`${AGREEMENT_DISPLAY_SELECT} WHERE framework_agreements.id = ?`).get(id), db);
}

async function createAgreement(ctx, req, res) {
  const user = requireUser(ctx, req);
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  const title = parseTextField(body.title, 'title', 160);
  const clientId = optionalId(ctx.db, 'clients', body.clientId, 'cliente');
  const ownerId = optionalId(ctx.db, 'people', body.ownerId, 'responsable');
  const endDate = parseAgreementEndDate(body.endDate);
  const amount = parseAgreementAmount(body.amount);
  const notes = parseShortText(body.notes, AGREEMENT_NOTES_LIMIT);
  const registryId = parseRegistryId(body.registryId);
  const links = parseWorkspaceLinks(body.links);
  const assignedUserId = parseAssignedUserId(ctx.db, body.assignedUserId);
  const nextActionDate = parseOptionalDate(body.nextActionDate, 'nextActionDate');
  const deliveryType = parseDeliveryType(body.deliveryType);
  const insert = ctx.db.prepare('INSERT INTO framework_agreements (id,title,client_id,owner_id,end_date,next_action_date,amount,notes,registry_id,assigned_user_id,delivery_type,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  let id;
  for (let attempt = 0; ; attempt += 1) {
    try {
      id = withTransaction(ctx.db, () => {
        const nextId = nextAgreementId(ctx.db);
        insert.run(nextId, title, clientId, ownerId, endDate, nextActionDate, amount, notes, registryId, assignedUserId, deliveryType, 'active', now, now);
        assertRecordInScope(ctx.db, user, 'agreements', 'agreement', nextId);
        replaceWorkspaceLinks(ctx.db, AGREEMENT_ENTITY_TYPE, nextId, links, user, now);
        appendEntityEvent(ctx.db, { type: AGREEMENT_ENTITY_TYPE, id: nextId, user, action: 'created', now });
        notifyAssignment(ctx.db, { recipientId: assignedUserId, actor: user, entityType: AGREEMENT_ENTITY_TYPE, entityId: nextId, entityTitle: title, now });
        return nextId;
      });
      break;
    } catch (error) {
      if (!isUniqueViolation(error) || attempt >= 4) throw error;
    }
  }
  sendJson(res, 201, { agreement: getAgreementForDisplay(ctx.db, id) });
}

const AGREEMENT_NOTES_LIMIT = 2000;

function parseAgreementEndDate(value) {
  return typeof value === 'string' ? value.trim().slice(0, 40) : '';
}

/** Agreement amount is optional: empty means 0 (not applicable); otherwise it must be >= 0. */
function parseAgreementAmount(value) {
  if (value === undefined || value === null || value === '') return 0;
  return Number(parseAmount(value));
}

async function updateAgreement(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const existing = ctx.db.prepare('SELECT * FROM framework_agreements WHERE id = ?').get(id);
  if (!existing) throw new HttpError(404, 'not_found', 'El acuerdo marco no existe.');
  const body = await readJson(req);
  ignoreDerivedNextActionDate(ctx.db, AGREEMENT_ENTITY_TYPE, id, body);
  const parsers = {
    title: ['title', (value) => parseTextField(value, 'title', 160)],
    clientId: ['client_id', (value) => optionalId(ctx.db, 'clients', value, 'cliente')],
    ownerId: ['owner_id', (value) => optionalId(ctx.db, 'people', value, 'responsable')],
    endDate: ['end_date', parseAgreementEndDate],
    nextActionDate: ['next_action_date', (value) => parseOptionalDate(value, 'nextActionDate')],
    amount: ['amount', parseAgreementAmount],
    notes: ['notes', (value) => parseShortText(value, AGREEMENT_NOTES_LIMIT)],
    registryId: ['registry_id', parseRegistryId],
    assignedUserId: ['assigned_user_id', (value) => parseAssignedUserId(ctx.db, value)],
    deliveryType: ['delivery_type', parseDeliveryType],
  };
  const changes = {};
  for (const [apiField, [column, parse]] of Object.entries(parsers)) {
    if (!Object.hasOwn(body, apiField)) continue;
    const next = parse(body[apiField]);
    if (next !== existing[column]) changes[column] = next;
  }
  // Sending `links` replaces the whole set, like initiatives and opportunities.
  const hasLinks = Object.hasOwn(body, 'links');
  const links = hasLinks ? parseWorkspaceLinks(body.links) : null;
  const columns = Object.keys(changes);
  if (columns.length > 0 || hasLinks) {
    const now = ctx.now().toISOString();
    withTransaction(ctx.db, () => {
      if (columns.length > 0) {
        ctx.db
          .prepare(`UPDATE framework_agreements SET ${columns.map((column) => `${column} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
          .run(...columns.map((column) => changes[column]), now, id);
      } else {
        ctx.db.prepare('UPDATE framework_agreements SET updated_at = ? WHERE id = ?').run(now, id);
      }
      if (hasLinks) replaceWorkspaceLinks(ctx.db, AGREEMENT_ENTITY_TYPE, id, links, user, now);
      appendEntityEvent(ctx.db, { type: AGREEMENT_ENTITY_TYPE, id, user, action: 'updated', detail: {
        fields: [...columns, ...(hasLinks ? ['links'] : [])],
        oldValues: Object.fromEntries(columns.map((column) => [column, existing[column]])),
        newValues: Object.fromEntries(columns.map((column) => [column, changes[column]])),
      }, now });
      if (Object.hasOwn(changes, 'assigned_user_id')) {
        notifyAssignment(ctx.db, { recipientId: changes.assigned_user_id, actor: user, entityType: AGREEMENT_ENTITY_TYPE, entityId: id, entityTitle: changes.title ?? existing.title, now });
      }
    });
  }
  sendJson(res, 200, { agreement: getAgreementForDisplay(ctx.db, id) });
}

/** Table of each entity type that owns record actions ("Notas y acciones"). */
const ACTION_ENTITY_TABLES = {
  opportunity: 'opportunities', initiative: 'initiatives', agreement: 'framework_agreements',
  delivery_project: 'delivery_projects', performance_review: 'performance_reviews',
};

/** Milestone owners: one dedicated table per record type, with the same title/due-date shape. */
const MILESTONE_ENTITIES = {
  opportunity: {
    table: 'opportunity_milestones', ownerTable: 'opportunities', ownerColumn: 'opportunity_id',
    ownerTitleColumn: 'title', ownerIdKey: 'opportunityId', ownerTitleKey: 'opportunityTitle',
    missing: 'La oportunidad no existe.', wrongOwner: 'El hito seleccionado no pertenece a esta oportunidad.',
  },
  delivery_project: {
    table: 'project_milestones', ownerTable: 'delivery_projects', ownerColumn: 'project_id',
    ownerTitleColumn: 'name', ownerIdKey: 'projectId', ownerTitleKey: 'projectTitle',
    missing: 'El proyecto no existe.', wrongOwner: 'El hito seleccionado no pertenece a este proyecto.',
  },
};
const MILESTONE_COLLECTION_PATHS = { '/api/opportunity-milestones': 'opportunity', '/api/project-milestones': 'delivery_project' };
const MILESTONE_COLUMNS = { opportunity: 'milestone_id', delivery_project: 'project_milestone_id' };
const MILESTONE_COLUMN_TYPES = { milestone_id: 'opportunity', project_milestone_id: 'delivery_project' };
const MILESTONE_JOIN = `LEFT JOIN opportunity_milestones AS opportunity_milestone ON opportunity_milestone.id = record_actions.milestone_id
  LEFT JOIN project_milestones AS project_milestone ON project_milestone.id = record_actions.project_milestone_id`;
const MILESTONE_TITLE = 'COALESCE(opportunity_milestone.title, project_milestone.title) AS milestone_title';
const MILESTONE_ACTION_SELECT = `SELECT record_actions.*, ${MILESTONE_TITLE} FROM record_actions ${MILESTONE_JOIN}`;

function milestoneConfig(type) {
  return MILESTONE_ENTITIES[type] || null;
}

function mapMilestone(row, type) {
  const config = milestoneConfig(type);
  const mapped = { id: row.id, title: row.title || '', dueDate: row.due_date || '', completed: Boolean(row.completed_at), completedAt: row.completed_at || '', createdAt: row.created_at, updatedAt: row.updated_at };
  mapped[config.ownerIdKey] = row[config.ownerColumn];
  mapped[config.ownerTitleKey] = row.owner_title || '';
  return mapped;
}

/** Locates a milestone id in either dedicated table, so `/api/milestones/:id` stays type-agnostic. */
function findMilestone(db, id) {
  for (const [type, config] of Object.entries(MILESTONE_ENTITIES)) {
    const row = db.prepare(`SELECT * FROM ${config.table} WHERE id = ?`).get(id);
    if (row) return { type, config, row };
  }
  return null;
}

function assertActionEntity(db, type, id) {
  if (!db.prepare(`SELECT id FROM ${ACTION_ENTITY_TABLES[type]} WHERE id = ?`).get(id)) throw new HttpError(404, 'not_found', 'El registro no existe.');
}

function mapRecordAction(row, comments = []) {
  const column = MILESTONE_COLUMNS[row.entity_type]
    || (row.milestone_id ? 'milestone_id' : row.project_milestone_id ? 'project_milestone_id' : '');
  return {
    id: row.id, text: row.text, kind: row.kind, status: row.status, dueDate: row.due_date || '',
    milestoneId: (column && row[column]) || '', milestoneTitle: row.milestone_title || '',
    userName: row.user_name, createdAt: row.created_at, completedAt: row.completed_at, comments,
  };
}

function appendRecordHistory(db, { type, id, user, action, detail = {}, now }) {
  appendEntityEvent(db, { type, id, user, action, detail, now });
  if (type === 'opportunity') {
    insertCardEvent(db, { cardId: id, user, action: 'updated', detail: { action, ...detail }, createdAt: now });
  }
}

function validateMilestoneAssociation(db, type, entityId, milestoneId) {
  if (!milestoneId) return null;
  const config = milestoneConfig(type);
  if (!config) throw validationError('Este registro no admite hitos.', 'milestoneId');
  const exists = db.prepare(`SELECT id FROM ${config.table} WHERE id = ? AND ${config.ownerColumn} = ?`).get(milestoneId, entityId);
  if (!exists) throw validationError(config.wrongOwner, 'milestoneId');
  return milestoneId;
}

/** Earliest due date of the record's pending actions ('' when none); see src/recordActions.js. */
function pendingActionDueDate(db, type, id) {
  const rows = db.prepare("SELECT kind, status, due_date FROM record_actions WHERE entity_type = ? AND entity_id = ? AND kind = 'action' AND status = 'pending'").all(type, id);
  return earliestPendingDueDate(rows.map((row) => ({ kind: row.kind, status: row.status, dueDate: row.due_date })));
}

/**
 * Keeps "Fecha próxima acción" in sync with pending dated actions: the earliest date wins, and the
 * field is cleared when none remain. Returns the record's resulting next action date.
 */
function syncNextActionDate(db, type, id, user, now) {
  const table = ACTION_ENTITY_TABLES[type];
  const current = db.prepare(`SELECT next_action_date FROM ${table} WHERE id = ?`).get(id)?.next_action_date ?? '';
  const derived = pendingActionDueDate(db, type, id) || '';
  if (derived === current) return current;
  db.prepare(`UPDATE ${table} SET next_action_date = ?, updated_at = ? WHERE id = ?`).run(derived, now, id);
  appendRecordHistory(db, { type, id, user, action: 'next_action_date_changed', detail: { from: current, to: derived }, now });
  return derived;
}

/**
 * While the next action date is derived from dated pending actions it is read-only: a value sent
 * with a record update is dropped, so saving an open form never overwrites the derived date.
 */
function ignoreDerivedNextActionDate(db, type, id, body) {
  if (body && Object.hasOwn(body, 'nextActionDate') && pendingActionDueDate(db, type, id)) delete body.nextActionDate;
}

/** Optional due date of an action: '' or a valid ISO date. Notes never have one. */
function parseActionDueDate(value) {
  return parseOptionalDate(value, 'dueDate');
}

/** Dated actions, pending or completed, across every record, for the calendar. */
function listScheduledActions(ctx, req, res) {
  const user = requireUser(ctx, req);
  // Only actions of records whose module the user can view (Inicio and Calendario share this feed).
  const rows = ctx.db.prepare(`${MILESTONE_ACTION_SELECT}
    WHERE record_actions.kind = 'action' AND record_actions.due_date <> ''
    ORDER BY record_actions.due_date, record_actions.created_at, record_actions.id`).all()
    .filter((row) => hasPermission(user.permissions, moduleForRecordType(row.entity_type), 'view')
      && isRecordInScope(ctx.db, user, moduleForRecordType(row.entity_type), row.entity_type, row.entity_id));
  sendJson(res, 200, { actions: rows.map((row) => ({ ...mapRecordAction(row), entityType: row.entity_type, entityId: row.entity_id })) });
}

/** Every milestone of one owner type, for the calendar; only type-specific fields are exposed. */
function listAllMilestones(ctx, req, res, type) {
  const user = requireUser(ctx, req);
  const config = milestoneConfig(type);
  const rows = ctx.db.prepare(`SELECT m.*, owner.${config.ownerTitleColumn} AS owner_title FROM ${config.table} m
    JOIN ${config.ownerTable} owner ON owner.id = m.${config.ownerColumn}
    ORDER BY m.due_date, m.created_at, m.id`).all();
  const moduleId = type === 'opportunity' ? 'opportunities' : 'projects';
  const entityType = type === 'opportunity' ? 'opportunity' : 'delivery_project';
  sendJson(res, 200, { milestones: rows.filter((row) => isRecordInScope(ctx.db, user, moduleId, entityType, row[config.ownerColumn])).map((row) => mapMilestone(row, type)) });
}

/** Milestones of one record, oldest due date first. */
function listMilestones(ctx, req, res, type, rawId) {
  requireUser(ctx, req);
  const config = milestoneConfig(type);
  const ownerId = decodeId(rawId);
  if (!ctx.db.prepare(`SELECT id FROM ${config.ownerTable} WHERE id = ?`).get(ownerId)) {
    throw new HttpError(404, 'not_found', config.missing);
  }
  const rows = ctx.db.prepare(`SELECT m.*, owner.${config.ownerTitleColumn} AS owner_title FROM ${config.table} m
    JOIN ${config.ownerTable} owner ON owner.id = m.${config.ownerColumn}
    WHERE m.${config.ownerColumn} = ? ORDER BY m.due_date, m.created_at, m.id`).all(ownerId);
  sendJson(res, 200, { milestones: rows.map((row) => mapMilestone(row, type)) });
}

async function createMilestone(ctx, req, res, type, rawId) {
  const user = requireUser(ctx, req);
  const config = milestoneConfig(type);
  const ownerId = decodeId(rawId);
  const body = await readJson(req);
  const title = parseTextField(body.title, 'title', 200);
  const dueDate = parseOptionalDate(body.dueDate, 'dueDate');
  const id = randomUUID();
  const now = ctx.now().toISOString();
  const milestone = withTransaction(ctx.db, () => {
    if (!ctx.db.prepare(`SELECT id FROM ${config.ownerTable} WHERE id = ?`).get(ownerId)) {
      throw new HttpError(404, 'not_found', config.missing);
    }
    ctx.db.prepare(`INSERT INTO ${config.table} (id, ${config.ownerColumn}, title, due_date, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)`)
      .run(id, ownerId, title, dueDate, now, now);
    appendRecordHistory(ctx.db, { type, id: ownerId, user, action: 'milestone_created', detail: { milestoneId: id, title, dueDate }, now });
    return { id, dueDate, title, completed: false, completedAt: '', createdAt: now, updatedAt: now, [config.ownerIdKey]: ownerId };
  });
  sendJson(res, 201, { milestone });
}

async function updateMilestone(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  const milestone = withTransaction(ctx.db, () => {
    const found = findMilestone(ctx.db, id);
    if (!found) throw new HttpError(404, 'not_found', 'El hito no existe.');
    const { type, config, row: existing } = found;
    const title = Object.hasOwn(body, 'title') ? parseTextField(body.title, 'title', 200) : existing.title;
    const dueDate = Object.hasOwn(body, 'dueDate') ? parseOptionalDate(body.dueDate, 'dueDate') : existing.due_date;
    if (Object.hasOwn(body, 'completed') && typeof body.completed !== 'boolean') throw validationError('El estado de finalización debe ser verdadero o falso.', 'completed');
    const completed = Object.hasOwn(body, 'completed') ? body.completed : Boolean(existing.completed_at);
    const completedAt = completed ? (existing.completed_at || now) : null;
    if (title !== existing.title || dueDate !== existing.due_date || completedAt !== (existing.completed_at || null)) {
      ctx.db.prepare(`UPDATE ${config.table} SET title = ?, due_date = ?, completed_at = ?, updated_at = ? WHERE id = ?`).run(title, dueDate, completedAt, now, id);
      if (completed !== Boolean(existing.completed_at)) {
        appendRecordHistory(ctx.db, { type, id: existing[config.ownerColumn], user, action: completed ? 'milestone_completed' : 'milestone_reopened', detail: { milestoneId: id, title, dueDate, completedAt: completedAt || '' }, now });
      }
      if (title !== existing.title || dueDate !== existing.due_date) {
        appendRecordHistory(ctx.db, { type, id: existing[config.ownerColumn], user, action: 'milestone_updated', detail: { milestoneId: id, from: { title: existing.title, dueDate: existing.due_date }, to: { title, dueDate } }, now });
      }
    }
    return mapMilestone(ctx.db.prepare(`SELECT * FROM ${config.table} WHERE id = ?`).get(id), type);
  });
  sendJson(res, 200, { milestone });
}

function deleteMilestone(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    const found = findMilestone(ctx.db, id);
    if (!found) throw new HttpError(404, 'not_found', 'El hito no existe.');
    const { type, config, row: existing } = found;
    const column = MILESTONE_COLUMNS[type];
    const actions = ctx.db.prepare(`SELECT id FROM record_actions WHERE ${column} = ?`).all(id).map((row) => row.id);
    for (const actionId of actions) {
      appendRecordHistory(ctx.db, { type, id: existing[config.ownerColumn], user, action: 'action_milestone_unlinked', detail: { actionId, milestoneId: id }, now });
    }
    ctx.db.prepare(`UPDATE record_actions SET ${column} = NULL WHERE ${column} = ?`).run(id);
    ctx.db.prepare(`DELETE FROM ${config.table} WHERE id = ?`).run(id);
    appendRecordHistory(ctx.db, { type, id: existing[config.ownerColumn], user, action: 'milestone_deleted', detail: { milestoneId: id, title: existing.title, dueDate: existing.due_date, unlinkedActionIds: actions }, now });
  });
  sendJson(res, 200, { deleted: true });
}

function listActions(ctx, req, res, type, rawId) {
  requireUser(ctx, req);
  const id = decodeId(rawId);
  assertActionEntity(ctx.db, type, id);
  const rows = ctx.db.prepare(`${MILESTONE_ACTION_SELECT}
    WHERE record_actions.entity_type = ? AND record_actions.entity_id = ? ORDER BY record_actions.created_at DESC`).all(type, id);
  const comments = ctx.db.prepare(`SELECT c.id, c.action_id, c.text, c.user_name, c.created_at
    FROM record_action_comments c JOIN record_actions a ON a.id = c.action_id
    WHERE a.entity_type = ? AND a.entity_id = ? ORDER BY c.created_at, c.id`).all(type, id);
  const commentsByAction = new Map();
  for (const comment of comments) {
    const actionComments = commentsByAction.get(comment.action_id) ?? [];
    actionComments.push({ id: comment.id, text: comment.text, userName: comment.user_name, createdAt: comment.created_at });
    commentsByAction.set(comment.action_id, actionComments);
  }
  sendJson(res, 200, { actions: rows.map((row) => mapRecordAction(row, commentsByAction.get(row.id) ?? [])) });
}

function listEntityEvents(ctx, req, res, type, rawId) {
  requireUser(ctx, req);
  const id = decodeId(rawId);
  const table = ACTION_ENTITY_TABLES[type];
  if (!table) throw new HttpError(404, 'not_found', 'El registro no existe.');
  const rows = ctx.db.prepare('SELECT id, action, detail, user_name, created_at FROM entity_events WHERE entity_type = ? AND entity_id = ? ORDER BY id DESC LIMIT 100').all(type, id);
  if (!ctx.db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(id) && rows.length === 0) throw new HttpError(404, 'not_found', 'El registro no existe.');
  sendJson(res, 200, { events: rows.map((row) => ({ id: Number(row.id), action: row.action, detail: safeParseJson(row.detail, {}), userName: row.user_name, createdAt: row.created_at })) });
}

async function createAction(ctx, req, res, type, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const body = await readJson(req);
  const text = parseTextField(body.text, 'acción', 500);
  const kind = body.kind === 'note' ? 'note' : 'action';
  const status = kind === 'note' ? 'note' : 'pending';
  const dueDate = kind === 'action' ? parseActionDueDate(body.dueDate) : '';
  const milestoneId = kind === 'action' ? validateMilestoneAssociation(ctx.db, type, id, body.milestoneId || '') : null;
  const milestoneColumn = MILESTONE_COLUMNS[type] || '';
  const now = ctx.now().toISOString();
  const actionId = randomUUID();
  const nextActionDate = withTransaction(ctx.db, () => {
    assertActionEntity(ctx.db, type, id);
    const columns = ['id', 'entity_type', 'entity_id', 'text', 'kind', 'status', 'user_id', 'user_name', 'created_at', 'due_date'];
    const values = [actionId, type, id, text, kind, status, user.id, user.name, now, dueDate];
    if (milestoneColumn) {
      columns.push(milestoneColumn);
      values.push(milestoneId);
    }
    ctx.db.prepare(`INSERT INTO record_actions (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...values);
    appendRecordHistory(ctx.db, { type, id, user, action: kind === 'note' ? 'note_created' : 'action_created', detail: { actionId, text, dueDate, milestoneId }, now });
    if (milestoneId) appendRecordHistory(ctx.db, { type, id, user, action: 'action_milestone_linked', detail: { actionId, milestoneId }, now });
    return syncNextActionDate(ctx.db, type, id, user, now);
  });
  const milestoneTitle = milestoneId ? findMilestone(ctx.db, milestoneId)?.row.title || '' : '';
  sendJson(res, 201, { action: { id: actionId, text, kind, status, dueDate, milestoneId: milestoneId || '', milestoneTitle, userName: user.name, createdAt: now, completedAt: null, comments: [] }, nextActionDate });
}

/**
 * PATCH an action: `status` ('pending' / 'completed') and/or `dueDate` ('' or an ISO date; only
 * for actions, not notes). The parent's "Fecha próxima acción" is re-synced in the same transaction
 * and returned as `nextActionDate`.
 */
async function updateAction(ctx, req, res, rawActionId) {
  const user = requireUser(ctx, req);
  const actionId = decodeId(rawActionId);
  const body = await readJson(req);
  const hasStatus = Object.hasOwn(body, 'status');
  const hasDueDate = Object.hasOwn(body, 'dueDate');
  const hasText = Object.hasOwn(body, 'text');
  const hasMilestone = Object.hasOwn(body, 'milestoneId');
  if (!hasStatus && !hasDueDate && !hasText && !hasMilestone) throw validationError('Indica al menos un cambio para guardar.');
  const status = body.status === 'completed' || body.status === 'pending' ? body.status : null;
  if (hasStatus && !status) throw validationError('El estado de la acción no es válido.', 'status');
  const nextText = hasText ? parseTextField(body.text, 'acción', 500) : null;
  const dueDate = hasDueDate ? parseActionDueDate(body.dueDate) : null;
  const now = ctx.now().toISOString();
  const { row, nextActionDate } = withTransaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT * FROM record_actions WHERE id = ?').get(actionId);
    if (!existing) throw new HttpError(404, 'not_found', 'La acción no existe.');
    if (existing.kind !== 'action' && (hasStatus || hasDueDate || hasMilestone)) throw validationError('Las notas solo permiten editar el texto.', 'text');
    const milestoneColumn = MILESTONE_COLUMNS[existing.entity_type] || '';
    const existingMilestoneId = milestoneColumn ? existing[milestoneColumn] || '' : '';
    const nextStatus = status || existing.status;
    const nextMilestoneId = hasMilestone ? validateMilestoneAssociation(ctx.db, existing.entity_type, existing.entity_id, body.milestoneId || '') : existingMilestoneId;
    const changes = {
      text: nextText ?? existing.text,
      status: nextStatus,
      due_date: dueDate ?? existing.due_date,
      completed_at: nextStatus === 'completed' ? (existing.completed_at || now) : null,
    };
    if (milestoneColumn) changes[milestoneColumn] = nextMilestoneId || null;
    const fields = Object.keys(changes).filter((field) => changes[field] !== existing[field]);
    if (fields.length) {
      ctx.db.prepare(`UPDATE record_actions SET ${fields.map((field) => `${field} = ?`).join(', ')} WHERE id = ?`).run(...fields.map((field) => changes[field]), actionId);
      const eventName = existing.kind === 'note' ? 'note_updated' : (status && status !== existing.status ? (status === 'completed' ? 'action_completed' : 'action_reopened') : 'action_updated');
      appendRecordHistory(ctx.db, { type: existing.entity_type, id: existing.entity_id, user, action: eventName, detail: { actionId, fields, from: Object.fromEntries(fields.map((field) => [field, existing[field]])), to: Object.fromEntries(fields.map((field) => [field, changes[field]])) }, now });
      if (milestoneColumn && fields.includes(milestoneColumn)) {
        appendRecordHistory(ctx.db, { type: existing.entity_type, id: existing.entity_id, user, action: changes[milestoneColumn] ? 'action_milestone_linked' : 'action_milestone_unlinked', detail: { actionId, from: existingMilestoneId, to: changes[milestoneColumn] || '' }, now });
      }
    }
    return {
      row: ctx.db.prepare(`${MILESTONE_ACTION_SELECT} WHERE record_actions.id = ?`).get(actionId),
      nextActionDate: syncNextActionDate(ctx.db, existing.entity_type, existing.entity_id, user, now),
    };
  });
  const comments = ctx.db.prepare('SELECT id, text, user_name AS userName, created_at AS createdAt FROM record_action_comments WHERE action_id = ? ORDER BY created_at, id').all(actionId);
  sendJson(res, 200, { action: mapRecordAction(row, comments), nextActionDate });
}

function deleteAction(ctx, req, res, rawActionId) {
  const user = requireUser(ctx, req);
  const actionId = decodeId(rawActionId);
  const now = ctx.now().toISOString();
  let nextActionDate = '';
  withTransaction(ctx.db, () => {
    const existing = ctx.db.prepare('SELECT * FROM record_actions WHERE id = ?').get(actionId);
    if (!existing) throw new HttpError(404, 'not_found', 'La acción o nota no existe.');
    ctx.db.prepare('DELETE FROM record_actions WHERE id = ?').run(actionId);
    const milestoneColumn = MILESTONE_COLUMNS[existing.entity_type] || '';
    const milestoneId = milestoneColumn ? existing[milestoneColumn] || '' : '';
    appendRecordHistory(ctx.db, { type: existing.entity_type, id: existing.entity_id, user, action: existing.kind === 'note' ? 'note_deleted' : 'action_deleted', detail: { actionId, text: existing.text, dueDate: existing.due_date, status: existing.status, milestoneId }, now });
    nextActionDate = syncNextActionDate(ctx.db, existing.entity_type, existing.entity_id, user, now);
  });
  sendJson(res, 200, { deleted: true, nextActionDate });
}

async function createActionComment(ctx, req, res, rawActionId) {
  const user = requireUser(ctx, req);
  const actionId = decodeId(rawActionId);
  const body = await readJson(req);
  const text = parseTextField(body.text, 'comentario', 500);
  const now = ctx.now().toISOString();
  const commentId = randomUUID();
  const comment = withTransaction(ctx.db, () => {
    const action = ctx.db.prepare('SELECT * FROM record_actions WHERE id = ?').get(actionId);
    if (!action || action.kind !== 'action') throw new HttpError(404, 'not_found', 'La acción no existe.');
    ctx.db.prepare('INSERT INTO record_action_comments (id,action_id,user_id,user_name,text,created_at) VALUES (?,?,?,?,?,?)').run(commentId, actionId, user.id, user.name, text, now);
    appendRecordHistory(ctx.db, { type: action.entity_type, id: action.entity_id, user, action: 'action_comment_added', detail: { actionId, commentId, text }, now });
    return { id: commentId, text, userName: user.name, createdAt: now };
  });
  sendJson(res, 201, { comment });
}

// ---------------------------------------------------------------------------
// Record comments ("Comentarios") with @mentions
// ---------------------------------------------------------------------------

const COMMENT_MAX_LENGTH = 4000;

/** Table and "missing" message of each entity type that has comments. */
const COMMENT_ENTITIES = {
  opportunity: { table: 'opportunities', titleColumn: 'title', missing: 'La oportunidad no existe.' },
  initiative: { table: 'initiatives', titleColumn: 'title', missing: 'La iniciativa no existe.' },
  agreement: { table: 'framework_agreements', titleColumn: 'title', missing: 'El acuerdo marco no existe.' },
  delivery_project: { table: 'delivery_projects', titleColumn: 'name', missing: 'El proyecto no existe.' },
};

/** The commented record (`{ id, title }`) or a 404 for its entity type. */
function requireCommentEntity(db, type, id) {
  const entity = COMMENT_ENTITIES[type];
  if (!entity) throw new HttpError(404, 'not_found', 'El registro no existe.');
  const row = db.prepare(`SELECT id, ${entity.titleColumn} AS title FROM ${entity.table} WHERE id = ?`).get(id);
  if (!row) throw new HttpError(404, 'not_found', entity.missing);
  return row;
}

/** Comment text: trimmed, 1..4000 characters. */
function parseCommentBody(value) {
  return parseTextField(value, 'comentario', COMMENT_MAX_LENGTH);
}

/** Mentioned user ids from the body tokens, keeping only existing users (unknown ids are ignored). */
function resolveMentions(db, body) {
  const exists = db.prepare('SELECT id FROM users WHERE id = ?');
  return extractMentionIds(body).filter((id) => exists.get(id));
}

function mapComment(row) {
  return {
    id: row.id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    userId: row.user_id || '',
    userName: row.user_name,
    body: row.body,
    mentions: safeParseJson(row.mentions, []),
    edited: Boolean(row.edited),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Notifies each mentioned user except the author. Callers run it inside the comment write
 * transaction, passing only the mentions that are new for this comment.
 */
function notifyMentions(db, { recipientIds, actor, entityType, entity, now }) {
  const actorName = actor?.name || 'Sistema';
  const message = buildMentionMessage({ actorName, entityType, entityId: entity.id, entityTitle: entity.title });
  const insert = db.prepare(
    `INSERT INTO notifications (id, user_id, actor_user_id, actor_name, kind, entity_type, entity_id, entity_title, message, created_at, read_at)
     VALUES (?, ?, ?, ?, 'mention', ?, ?, ?, ?, ?, NULL)`,
  );
  for (const recipientId of recipientIds) {
    if (!recipientId || recipientId === actor?.id) continue;
    insert.run(randomUUID(), recipientId, actor?.id ?? null, actorName, entityType, entity.id, entity.title, message, now);
  }
}

/** Comments of a record, oldest first. */
function listComments(ctx, req, res, type, rawId) {
  requireUser(ctx, req);
  const id = decodeId(rawId);
  requireCommentEntity(ctx.db, type, id);
  const rows = ctx.db
    .prepare('SELECT * FROM entity_comments WHERE entity_type = ? AND entity_id = ? ORDER BY created_at, rowid')
    .all(type, id);
  sendJson(res, 200, { comments: rows.map(mapComment) });
}

async function createComment(ctx, req, res, type, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const body = parseCommentBody((await readJson(req)).body);
  const now = ctx.now().toISOString();
  const commentId = randomUUID();
  const comment = withTransaction(ctx.db, () => {
    const entity = requireCommentEntity(ctx.db, type, id);
    const mentions = resolveMentions(ctx.db, body);
    ctx.db.prepare(
      `INSERT INTO entity_comments (id, entity_type, entity_id, user_id, user_name, body, mentions, edited, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(commentId, type, id, user.id, user.name, body, JSON.stringify(mentions), now, now);
    notifyMentions(ctx.db, { recipientIds: mentions, actor: user, entityType: type, entity, now });
    appendRecordHistory(ctx.db, { type, id, user, action: 'comment_created', detail: { commentId, body }, now });
    return mapComment(ctx.db.prepare('SELECT * FROM entity_comments WHERE id = ?').get(commentId));
  });
  sendJson(res, 201, { comment });
}

/** The comment row, a 404 when missing or a 403 when the current user is not its author. */
function requireOwnComment(db, user, id) {
  const existing = db.prepare('SELECT * FROM entity_comments WHERE id = ?').get(id);
  if (!existing) throw new HttpError(404, 'not_found', 'El comentario no existe.');
  if (!existing.user_id || existing.user_id !== user.id) {
    throw new HttpError(403, 'forbidden', 'Solo el autor puede modificar este comentario.');
  }
  return existing;
}

/** Edits the body; only mentions that are new for this comment notify. */
async function updateComment(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const payload = await readJson(req);
  const now = ctx.now().toISOString();
  const comment = withTransaction(ctx.db, () => {
    const existing = requireOwnComment(ctx.db, user, id);
    const body = parseCommentBody(payload.body);
    const mentions = resolveMentions(ctx.db, body);
    const added = newMentionIds(safeParseJson(existing.mentions, []), mentions);
    if (body !== existing.body) {
      ctx.db.prepare('UPDATE entity_comments SET body = ?, mentions = ?, edited = 1, updated_at = ? WHERE id = ?')
        .run(body, JSON.stringify(mentions), now, id);
      appendRecordHistory(ctx.db, { type: existing.entity_type, id: existing.entity_id, user, action: 'comment_updated', detail: { commentId: id, from: existing.body, to: body }, now });
    }
    if (added.length > 0) {
      const entity = requireCommentEntity(ctx.db, existing.entity_type, existing.entity_id);
      notifyMentions(ctx.db, { recipientIds: added, actor: user, entityType: existing.entity_type, entity, now });
    }
    return mapComment(ctx.db.prepare('SELECT * FROM entity_comments WHERE id = ?').get(id));
  });
  sendJson(res, 200, { comment });
}

function deleteComment(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  withTransaction(ctx.db, () => {
    const existing = requireOwnComment(ctx.db, user, id);
    ctx.db.prepare('DELETE FROM entity_comments WHERE id = ?').run(id);
    appendRecordHistory(ctx.db, { type: existing.entity_type, id: existing.entity_id, user, action: 'comment_deleted', detail: { commentId: id, body: existing.body }, now: ctx.now().toISOString() });
  });
  sendJson(res, 200, { deleted: true });
}

function parseEventLimit(rawLimit) {
  if (rawLimit === null || rawLimit.trim() === '') return 50;
  const parsed = Number(rawLimit);
  if (!Number.isFinite(parsed)) {
    throw validationError('El límite debe ser un número entero.');
  }
  return Math.min(200, Math.max(1, Math.trunc(parsed)));
}

function listEvents(ctx, req, res, rawId, query) {
  requireUser(ctx, req);
  const id = decodeId(rawId);

  const card = ctx.db.prepare('SELECT id FROM opportunities WHERE id = ?').get(id);
  const limit = parseEventLimit(query.get('limit'));
  if (!card) {
    const preserved = ctx.db.prepare(`SELECT id, action, detail, user_name, created_at FROM entity_events
      WHERE entity_type = 'opportunity' AND entity_id = ? ORDER BY id DESC LIMIT ?`).all(id, limit);
    if (preserved.length === 0) throw notFoundError();
    sendJson(res, 200, { events: preserved.map(mapEvent) });
    return;
  }
  const rows = ctx.db
    .prepare(
      `SELECT id, action, detail, user_name, created_at
         FROM card_events
        WHERE card_id = ?
        ORDER BY id DESC
        LIMIT ?`,
    )
    .all(id, limit);

  sendJson(res, 200, { events: rows.map(mapEvent) });
}

function decodeId(rawId) {
  try {
    return decodeURIComponent(rawId);
  } catch {
    throw notFoundError();
  }
}

/** Minimal user directory for the "Asignado a" selector: never emails, roles or secrets. */
function listUsers(ctx, req, res) {
  requireUser(ctx, req);
  const users = ctx.db.prepare('SELECT id, name FROM users ORDER BY name COLLATE NOCASE, id').all();
  sendJson(res, 200, { users: users.map((row) => ({ id: row.id, name: row.name })) });
}

const NOTIFICATION_LIST_LIMIT = 50;

function mapNotification(row) {
  return {
    id: row.id,
    kind: row.kind,
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityTitle: row.entity_title,
    message: row.message,
    actorName: row.actor_name,
    createdAt: row.created_at,
    readAt: row.read_at || null,
  };
}

/** The current user's newest notifications plus their total unread count. */
function listNotifications(ctx, req, res) {
  const user = requireUser(ctx, req);
  const rows = ctx.db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(user.id, NOTIFICATION_LIST_LIMIT);
  const unread = ctx.db.prepare('SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND read_at IS NULL').get(user.id);
  sendJson(res, 200, { notifications: rows.map(mapNotification), unreadCount: Number(unread.count) });
}

/** Another user's notification answers 404 like a missing one, so ids never leak. */
function markNotificationRead(ctx, req, res, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const existing = ctx.db.prepare('SELECT * FROM notifications WHERE id = ? AND user_id = ?').get(id, user.id);
  if (!existing) throw new HttpError(404, 'not_found', 'La notificación no existe.');
  if (!existing.read_at) {
    ctx.db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?').run(ctx.now().toISOString(), id, user.id);
  }
  sendJson(res, 200, { notification: mapNotification(ctx.db.prepare('SELECT * FROM notifications WHERE id = ?').get(id)) });
}

function markAllNotificationsRead(ctx, req, res) {
  const user = requireUser(ctx, req);
  const result = ctx.db
    .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
    .run(ctx.now().toISOString(), user.id);
  sendJson(res, 200, { updated: Number(result.changes), unreadCount: 0 });
}

const MIN_REPORT_YEAR = 2000;
const MAX_REPORT_YEAR = 2100;

/** Snapshots are generated lazily: every report endpoint first stores any missing elapsed month. */
function prepareReports(ctx, req) {
  requireUser(ctx, req);
  const now = ctx.now();
  ensureMonthlyReports(ctx.db, now);
  return now;
}

function scopedReportDataset(ctx, user) {
  const dataset = loadReportDataset(ctx.db);
  const definitions = [
    ['opportunities', 'opportunity', 'opportunities'],
    ['initiatives', 'initiative', 'initiatives'],
    ['agreements', 'agreement', 'agreements'],
  ];
  const visible = new Map();
  for (const [key, type, moduleId] of definitions) {
    const records = hasPermission(user.permissions, moduleId, 'view')
      ? (dataset[key] || []).filter((row) => isRecordInScope(ctx.db, user, moduleId, type, row.id))
      : [];
    dataset[key] = records;
    visible.set(type, new Set(records.map((row) => row.id)));
  }
  const rowVisible = (row) => {
    const ids = visible.get(row.entity_type);
    return ids ? ids.has(row.entity_id) : true;
  };
  for (const key of ['events', 'comments', 'actions', 'actionComments']) dataset[key] = (dataset[key] || []).filter(rowVisible);
  return dataset;
}

function monthlyAggregates(ctx, req, res, query) {
  const user = requireUser(ctx, req);
  const now = prepareReports(ctx, req);
  const raw = query?.get('year');
  const year = raw === null || raw === undefined || raw === '' ? now.getUTCFullYear() : Number(raw);
  if (!Number.isInteger(year) || year < MIN_REPORT_YEAR || year > MAX_REPORT_YEAR) {
    throw validationError(`El año debe estar entre ${MIN_REPORT_YEAR} y ${MAX_REPORT_YEAR}.`, 'year');
  }
  sendJson(res, 200, buildYearAggregates(scopedReportDataset(ctx, user), year));
}

function listReportSnapshots(ctx, req, res) {
  const user = requireUser(ctx, req);
  assertSnapshotReportAccess(user);
  const now = prepareReports(ctx, req);
  sendJson(res, 200, { snapshots: listMonthlyReports(ctx.db), currentPeriod: currentPeriod(now) });
}

function assertSnapshotReportAccess(user) {
  const sourceModules = ['opportunities', 'initiatives', 'agreements'];
  if (sourceModules.some((moduleId) => !hasPermission(user.permissions, moduleId, 'view') || effectiveScope(user, moduleId) !== 'global')) {
    throw new HttpError(403, 'report_scope_unavailable', 'El informe mensual histórico requiere acceso global de lectura a sus módulos de origen.');
  }
}

function getReportSnapshot(ctx, req, res, rawPeriod) {
  const user = requireUser(ctx, req);
  assertSnapshotReportAccess(user);
  prepareReports(ctx, req);
  const period = decodeId(rawPeriod);
  if (!isValidPeriod(period)) throw validationError('El periodo debe tener el formato AAAA-MM.', 'period');
  const snapshot = getMonthlyReport(ctx.db, period);
  if (!snapshot) throw new HttpError(404, 'not_found', 'No hay informe guardado para ese mes.');
  sendJson(res, 200, snapshot);
}

/** The month in progress ("en vivo"): built by the same builder on every request, never stored. */
function liveMonthlyReport(ctx, req, res) {
  const user = requireUser(ctx, req);
  const now = prepareReports(ctx, req);
  const period = currentPeriod(now);
  const generatedAt = now.toISOString();
  sendJson(res, 200, { period, generatedAt, live: true, report: buildMonthlyReport(scopedReportDataset(ctx, user), period, { generatedAt, live: true }) });
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

const OPPORTUNITY_ITEM_PATTERN = /^\/api\/opportunities\/([^/]+)$/;
const OPPORTUNITY_ARCHIVE_PATTERN = /^\/api\/opportunities\/([^/]+)\/(archive|restore)$/;
const OPPORTUNITY_EVENTS_PATTERN = /^\/api\/opportunities\/([^/]+)\/events$/;
const MILESTONES_PATTERN = /^\/api\/(opportunities|delivery-projects)\/([^/]+)\/milestones$/;
const MASTER_ITEM_PATTERN = /^\/api\/(clients|towers|people|services|lobs)\/([^/]+)$/;
const SERVICE_YEAR_ITEM_PATTERN = /^\/api\/service-years\/([^/]+)$/;
const SERVICE_YEAR_COPY_PATTERN = /^\/api\/service-years\/([^/]+)\/copy-from\/([^/]+)$/;
const ACTIONS_PATTERN = /^\/api\/(initiatives|opportunities|agreements|delivery-projects|performance-reviews)\/([^/]+)\/actions$/;
const ACTION_ITEM_PATTERN = /^\/api\/actions\/([^/]+)$/;
const MILESTONE_ITEM_PATTERN = /^\/api\/milestones\/([^/]+)$/;
const ACTION_COMMENTS_PATTERN = /^\/api\/actions\/([^/]+)\/comments$/;
const INITIATIVE_ITEM_PATTERN = /^\/api\/initiatives\/([^/]+)$/;
const INITIATIVE_ARCHIVE_PATTERN = /^\/api\/initiatives\/([^/]+)\/(archive|restore)$/;
const INITIATIVE_CONVERT_PATTERN = /^\/api\/initiatives\/([^/]+)\/convert$/;
const INITIATIVE_OPPORTUNITY_LINK_PATTERN = /^\/api\/initiatives\/([^/]+)\/opportunities\/([^/]+)$/;
const INITIATIVE_EVENTS_PATTERN = /^\/api\/initiatives\/([^/]+)\/events$/;
const AGREEMENT_ITEM_PATTERN = /^\/api\/agreements\/([^/]+)$/;
const AGREEMENT_EVENTS_PATTERN = /^\/api\/agreements\/([^/]+)\/events$/;
const OWNED_EVENTS_PATTERN = /^\/api\/(delivery-projects|performance-reviews)\/([^/]+)\/events$/;
const NOTIFICATION_READ_PATTERN = /^\/api\/notifications\/([^/]+)\/read$/;
const ENTITY_COMMENTS_PATTERN = /^\/api\/(opportunities|initiatives|agreements|delivery-projects)\/([^/]+)\/comments$/;
const COMMENT_ITEM_PATTERN = /^\/api\/comments\/([^/]+)$/;
const REPORT_SNAPSHOT_PATTERN = /^\/api\/reports\/monthly-snapshots\/([^/]+)$/;
const COMMENT_ENTITY_TYPES = { opportunities: 'opportunity', initiatives: 'initiative', agreements: 'agreement', 'delivery-projects': 'delivery_project' };

async function handleApi(ctx, req, res, pathname, query) {
  // CSRF guard runs before any handler, including the auth routes.
  assertSameOrigin(req);

  // Authorization of every route: a session (401), no pending forced password change, and the
  // module permission the route needs (403). See server/authorization.js.
  const access = resolveRouteAccess(ctx.db, req.method, pathname);
  if (!access.public && !access.unknown) {
    const user = requireUser(ctx, req);
    req.authUser = user;
    assertPasswordChangeNotPending(user, pathname);
    assertLimitedReadOnly(user, req.method, pathname, query);
    assertAccess(user, access);
    assertScopedRoute(ctx.db, user, pathname, req.method);
  }

  if (pathname === '/api/me/password') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return changeOwnPassword(ctx, req, res, requireUser(ctx, req));
  }

  if (pathname.startsWith('/api/admin/')) {
    const admin = routeAdminApi(ctx, req, res, pathname, requireUser(ctx, req));
    if (admin) return admin;
  }

  if (pathname === '/api/resources' || pathname.startsWith('/api/resources/')) {
    const result = await routeResourceApi(req, res, pathname, { resourcesDir: ctx.config.resourcesDir, user: req.authUser });
    if (result !== false) return result;
  }

  if (pathname === '/api/health') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return health(ctx, res);
  }

  if (pathname === '/api/version') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return version(res);
  }

  if (pathname === '/api/auth/register') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return register(ctx, req, res);
  }

  if (pathname === '/api/auth/login') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return login(ctx, req, res);
  }

  if (pathname === '/api/auth/logout') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return logout(ctx, req, res);
  }

  if (pathname === '/api/me') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return me(ctx, req, res);
  }

  if (pathname === '/api/users') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listUsers(ctx, req, res);
  }

  if (pathname === '/api/notifications') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listNotifications(ctx, req, res);
  }
  if (pathname === '/api/notifications/read-all') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return markAllNotificationsRead(ctx, req, res);
  }
  const notificationRead = NOTIFICATION_READ_PATTERN.exec(pathname);
  if (notificationRead) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return markNotificationRead(ctx, req, res, notificationRead[1]);
  }

  const entityComments = ENTITY_COMMENTS_PATTERN.exec(pathname);
  if (entityComments) {
    const type = COMMENT_ENTITY_TYPES[entityComments[1]];
    if (req.method === 'GET') return listComments(ctx, req, res, type, entityComments[2]);
    if (req.method === 'POST') return createComment(ctx, req, res, type, entityComments[2]);
    return rejectMethod(res, 'GET', 'POST');
  }
  const commentItem = COMMENT_ITEM_PATTERN.exec(pathname);
  if (commentItem) {
    if (req.method === 'PATCH') return updateComment(ctx, req, res, commentItem[1]);
    if (req.method === 'DELETE') return deleteComment(ctx, req, res, commentItem[1]);
    return rejectMethod(res, 'PATCH', 'DELETE');
  }

  if (pathname === '/api/reports/monthly') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return monthlyAggregates(ctx, req, res, query);
  }
  if (pathname === '/api/reports/monthly-snapshots') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listReportSnapshots(ctx, req, res);
  }
  if (pathname === '/api/reports/monthly-live') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return liveMonthlyReport(ctx, req, res);
  }
  const reportSnapshot = REPORT_SNAPSHOT_PATTERN.exec(pathname);
  if (reportSnapshot) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return getReportSnapshot(ctx, req, res, reportSnapshot[1]);
  }

  if (pathname === '/api/service-years') {
    if (req.method === 'GET') return listServiceYears(ctx, req, res);
    if (req.method === 'POST') return createServiceYear(ctx, req, res);
    return rejectMethod(res, 'GET', 'POST');
  }
  const serviceYearCopy = SERVICE_YEAR_COPY_PATTERN.exec(pathname);
  if (serviceYearCopy) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return copyServiceYear(ctx, req, res, serviceYearCopy[1], serviceYearCopy[2]);
  }
  const serviceYearItem = SERVICE_YEAR_ITEM_PATTERN.exec(pathname);
  if (serviceYearItem) {
    if (req.method !== 'DELETE') return rejectMethod(res, 'DELETE');
    return deleteServiceYear(ctx, req, res, serviceYearItem[1]);
  }

  const masterItem = MASTER_ITEM_PATTERN.exec(pathname);
  if (masterItem) {
    if (req.method === 'PATCH') return mutateMaster(ctx, req, res, masterItem[1], masterItem[2]);
    if (req.method === 'DELETE') return mutateMaster(ctx, req, res, masterItem[1], masterItem[2]);
    return rejectMethod(res, 'PATCH', 'DELETE');
  }
  if (Object.hasOwn(MASTER_CONFIG, pathname.slice('/api/'.length)) && pathname.split('/').length === 3) {
    const kind = pathname.slice('/api/'.length);
    if (req.method === 'GET') return listMaster(ctx, req, res, kind, query);
    if (req.method === 'POST') return mutateMaster(ctx, req, res, kind);
    return rejectMethod(res, 'GET', 'POST');
  }
  if (pathname === '/api/initiatives') {
    if (req.method === 'GET') return listInitiatives(ctx, req, res, query);
    if (req.method === 'POST') return mutateInitiative(ctx, req, res);
    return rejectMethod(res, 'GET', 'POST');
  }
  const initiativeArchiveMatch = INITIATIVE_ARCHIVE_PATTERN.exec(pathname);
  if (initiativeArchiveMatch) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return setInitiativeArchive(ctx, req, res, initiativeArchiveMatch[1], initiativeArchiveMatch[2] === 'archive');
  }
  const initiativeConvertMatch = INITIATIVE_CONVERT_PATTERN.exec(pathname);
  if (initiativeConvertMatch) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return createOpportunity(ctx, req, res, initiativeConvertMatch[1]);
  }
  const initiativeOpportunityLink = INITIATIVE_OPPORTUNITY_LINK_PATTERN.exec(pathname);
  if (initiativeOpportunityLink) {
    if (req.method !== 'DELETE') return rejectMethod(res, 'DELETE');
    return unlinkInitiativeOpportunity(ctx, req, res, initiativeOpportunityLink[1], initiativeOpportunityLink[2]);
  }
  if (pathname === '/api/agreements') {
    if (req.method === 'GET') return listAgreements(ctx, req, res);
    if (req.method === 'POST') return createAgreement(ctx, req, res);
    return rejectMethod(res, 'GET', 'POST');
  }

  if (pathname === '/api/auth/activity') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return sessionActivity(ctx, req, res);
  }
  const agreementEvents = AGREEMENT_EVENTS_PATTERN.exec(pathname);
  if (agreementEvents) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listEntityEvents(ctx, req, res, 'agreement', agreementEvents[1]);
  }
  const agreementItem = AGREEMENT_ITEM_PATTERN.exec(pathname);
  if (agreementItem) {
    if (req.method === 'DELETE') return deleteAgreement(ctx, req, res, agreementItem[1]);
    if (req.method !== 'PATCH') return rejectMethod(res, 'PATCH', 'DELETE');
    return updateAgreement(ctx, req, res, agreementItem[1]);
  }
  const initiativeItem = INITIATIVE_ITEM_PATTERN.exec(pathname);
  if (initiativeItem) {
    if (req.method === 'DELETE') return deleteRecord(ctx, req, res, 'initiative', initiativeItem[1]);
    if (req.method !== 'PATCH') return rejectMethod(res, 'PATCH', 'DELETE');
    return mutateInitiative(ctx, req, res, initiativeItem[1]);
  }
  const actionList = ACTIONS_PATTERN.exec(pathname);
  if (actionList) {
    const type = RECORD_ACTION_ENTITY_TYPES[actionList[1]];
    if (req.method === 'GET') return listActions(ctx, req, res, type, actionList[2]);
    if (req.method === 'POST') return createAction(ctx, req, res, type, actionList[2]);
    return rejectMethod(res, 'GET', 'POST');
  }
  if (Object.hasOwn(MILESTONE_COLLECTION_PATHS, pathname)) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listAllMilestones(ctx, req, res, MILESTONE_COLLECTION_PATHS[pathname]);
  }
  const ownerMilestones = MILESTONES_PATTERN.exec(pathname);
  if (ownerMilestones) {
    const type = MILESTONE_ENTITY_PATHS[ownerMilestones[1]];
    if (req.method === 'GET') return listMilestones(ctx, req, res, type, ownerMilestones[2]);
    if (req.method === 'POST') return createMilestone(ctx, req, res, type, ownerMilestones[2]);
    return rejectMethod(res, 'GET', 'POST');
  }
  const milestoneItem = MILESTONE_ITEM_PATTERN.exec(pathname);
  if (milestoneItem) {
    if (req.method === 'PATCH') return updateMilestone(ctx, req, res, milestoneItem[1]);
    if (req.method === 'DELETE') return deleteMilestone(ctx, req, res, milestoneItem[1]);
    return rejectMethod(res, 'PATCH', 'DELETE');
  }
  const initiativeEvents = INITIATIVE_EVENTS_PATTERN.exec(pathname);
  if (initiativeEvents) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listEntityEvents(ctx, req, res, 'initiative', initiativeEvents[1]);
  }
  const ownedEvents = OWNED_EVENTS_PATTERN.exec(pathname);
  if (ownedEvents) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listEntityEvents(ctx, req, res, RECORD_ACTION_ENTITY_TYPES[ownedEvents[1]], ownedEvents[2]);
  }
  if (pathname === '/api/actions') {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listScheduledActions(ctx, req, res);
  }
  const actionItem = ACTION_ITEM_PATTERN.exec(pathname);
  if (actionItem) {
    if (req.method === 'PATCH') return updateAction(ctx, req, res, actionItem[1]);
    if (req.method === 'DELETE') return deleteAction(ctx, req, res, actionItem[1]);
    return rejectMethod(res, 'PATCH', 'DELETE');
  }
  const actionComments = ACTION_COMMENTS_PATTERN.exec(pathname);
  if (actionComments) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return createActionComment(ctx, req, res, actionComments[1]);
  }

  if (pathname === '/api/opportunities') {
    if (req.method === 'GET') return listOpportunities(ctx, req, res, query);
    if (req.method === 'POST') return createOpportunity(ctx, req, res);
    return rejectMethod(res, 'GET', 'POST');
  }

  const archiveMatch = OPPORTUNITY_ARCHIVE_PATTERN.exec(pathname);
  if (archiveMatch) {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return setOpportunityArchive(ctx, req, res, archiveMatch[1], archiveMatch[2] === 'archive');
  }

  const eventsMatch = OPPORTUNITY_EVENTS_PATTERN.exec(pathname);
  if (eventsMatch) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return listEvents(ctx, req, res, eventsMatch[1], query);
  }

  const itemMatch = OPPORTUNITY_ITEM_PATTERN.exec(pathname);
  if (itemMatch) {
    if (req.method === 'DELETE') return deleteRecord(ctx, req, res, 'opportunity', itemMatch[1]);
    if (req.method !== 'PATCH') return rejectMethod(res, 'PATCH', 'DELETE');
    return patchOpportunity(ctx, req, res, itemMatch[1]);
  }

  const operations = routeOperationsApi(ctx, req, res, pathname);
  if (operations) return operations;

  throw new HttpError(404, 'not_found', 'Recurso no encontrado.');
}

function splitRequestUrl(rawUrl) {
  const value = typeof rawUrl === 'string' && rawUrl !== '' ? rawUrl : '/';
  const queryIndex = value.indexOf('?');
  return {
    pathname: queryIndex === -1 ? value : value.slice(0, queryIndex),
    query: new URLSearchParams(queryIndex === -1 ? '' : value.slice(queryIndex + 1)),
  };
}

/**
 * Builds the HTTP server.
 *
 * @param {object} deps
 * @param {import('node:sqlite').DatabaseSync} deps.db - open, migrated database handle.
 * @param {object} deps.config - result of loadConfig().
 * @param {ReturnType<typeof createLoginThrottle>} [deps.throttle] - optional shared throttle.
 * @param {() => Date} [deps.now] - injectable clock (tests).
 * @param {{ error: (message: string) => void }} [deps.logger]
 * @returns {import('node:http').Server}
 */
export function createServer(deps = {}) {
  const { db, config } = deps;
  if (!db) throw new Error('createServer requires a database instance');
  if (!config || typeof config.sessionSecret !== 'string' || config.sessionSecret === '') {
    throw new Error('createServer requires a config with a session secret');
  }

  const logger = deps.logger ?? defaultLogger;
  const ctx = {
    db,
    config,
    throttle: deps.throttle ?? createLoginThrottle(),
    registerThrottle: deps.registerThrottle ?? createLoginThrottle({ maxAttempts: 10 }),
    now: deps.now ?? (() => new Date()),
  };

  return http.createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff');

    const { pathname, query } = splitRequestUrl(req.url);

    const run = pathname === '/api' || pathname.startsWith('/api/')
      ? handleApi(ctx, req, res, pathname, query)
      : pathname.startsWith(RESOURCES_PREFIX)
        ? serveResource(req, res, pathname, {
          resourcesDir: config.resourcesDir,
          isAuthenticated: () => {
            const user = getSessionUser(req, ctx, ctx.now());
            if (!user) return false;
            // "Recursos" is a module: a signed-in user without it gets 403, not the document.
            if (user.mustChangePassword || !hasPermission(user.permissions, 'resources', 'view')) throw forbiddenError('No tienes permiso para consultar los recursos.');
            return true;
          },
        })
      : (req.method === 'GET' || req.method === 'HEAD'
        ? serveStatic(req, res, pathname, { distDir: config.distDir })
        : Promise.reject(new HttpError(405, 'method_not_allowed', 'Método no permitido.')));

    Promise.resolve(run).catch((error) => {
      if (!(error instanceof HttpError)) {
        logger.error(`[crm] unhandled request error: ${error?.stack ?? error}`);
      }
      sendError(res, error);
    });
  });
}

export { STAGES, EDITABLE_FIELDS };
