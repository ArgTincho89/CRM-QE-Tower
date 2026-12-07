import { randomUUID } from 'node:crypto';
import { getSessionUser } from './auth.js';
import { assertRecordInAnyScope, assertRecordInScope, isRecordInAnyScope, isRecordInScope } from './dataScope.js';
import { parseSpanishNumber } from './csv.js';
import { withTransaction } from './db.js';
import { HttpError, readJson, sendJson } from './http.js';
import {
  assignmentCapacityExceeded, CAREER_LEVELS, DEFAULT_DELIVERY_PROJECT_STATUS, DEFAULT_PERFORMANCE_STATUS, DELIVERY_PROJECT_STATUSES, DELIVERY_TYPES, PERFORMANCE_RESULT_COMMENT_MAX, PERFORMANCE_STATUSES, TALENT_CATEGORIES, TALENT_PROFILES, TALENT_LEVEL_CATEGORIES, TALENT_ROLES,
  normalizeDeliveryTarget, normalizeNaq, parseTalentProfiles, parseTestingScope,
} from '../src/people.js';
import { earliestPendingDueDate } from '../src/recordActions.js';
import { CERTIFICATION_STATUSES, DEFAULT_CERTIFICATION_STATUS } from '../src/training.js';
import { deleteWorkspaceLinks, loadWorkspaceLinks, loadWorkspaceLinksByEntity, parseWorkspaceLinks, replaceWorkspaceLinks, sameWorkspaceLinks } from './workspaceLinks.js';

/**
 * Authenticated CRUD of the "People" and "Proyectos" sections: talents, talent skills, activity
 * catalog, assignments, training catalog, training plan, performance reviews and projects. Every
 * mutation is recorded in `entity_events`; deletes are guarded by relations, and
 * `GET /api/<resource>/<id>/links` lists those relations before deleting.
 */

function validationError(message, field) {
  return new HttpError(400, 'validation_error', message, field);
}

/** ISO calendar date of a server timestamp. Result dates never come from the request body. */
function serverDate(now) {
  const parsed = new Date(now);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
}

/** The user already authenticated and authorized by handleApi (server/authorization.js). */
function requireUser(ctx, req) {
  if (req.authUser) return req.authUser;
  const user = getSessionUser(req, ctx, ctx.now());
  if (!user) throw new HttpError(401, 'unauthorized', 'La sesión no es válida o ha expirado.');
  req.authUser = user;
  return user;
}

function rejectMethod(res, ...allowed) {
  res.setHeader('allow', allowed.join(', '));
  throw new HttpError(405, 'method_not_allowed', 'Método no permitido.');
}

function decodeId(rawId) {
  try {
    return decodeURIComponent(rawId);
  } catch {
    throw new HttpError(404, 'not_found', 'El registro no existe.');
  }
}

function joinSpanish(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Field parsers: each returns the column value or throws a 400 naming the body field.
// ---------------------------------------------------------------------------

function text(key, label, { max = 240, required = false } = {}) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null) value = '';
      if (typeof value === 'number') value = String(value);
      if (typeof value !== 'string') throw validationError(`El campo «${label}» debe ser texto.`, key);
      const trimmed = value.trim();
      if (required && trimmed === '') throw validationError(`El campo «${label}» es obligatorio.`, key);
      if (trimmed.length > max) throw validationError(`El campo «${label}» no puede superar los ${max} caracteres.`, key);
      return trimmed;
    },
  };
}

function oneOf(key, label, allowed) {
  const base = text(key, label);
  return {
    key,
    parse(value) {
      const trimmed = base.parse(value);
      if (trimmed !== '' && !allowed.includes(trimmed)) throw validationError(`El campo «${label}» debe ser uno de: ${allowed.join(', ')}.`, key);
      return trimmed;
    },
  };
}

/** Free text mapped through `normalize` (e.g. legacy English values to their Spanish choice). */
function normalizedText(key, label, normalize, options) {
  const base = text(key, label, options);
  return { key, parse: (value) => normalize(base.parse(value)) };
}

function number(key, label, { min = 0, max = 100000, required = false, integer = false } = {}) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
        if (required) throw validationError(`El campo «${label}» es obligatorio.`, key);
        return null;
      }
      const parsed = typeof value === 'number' || typeof value === 'string' ? parseSpanishNumber(String(value).replace('%', '')) : null;
      if (parsed === null) throw validationError(`El campo «${label}» debe ser un número.`, key);
      if (integer && !Number.isInteger(parsed)) throw validationError(`El campo «${label}» debe ser un número entero.`, key);
      if (parsed < min || parsed > max) throw validationError(`El campo «${label}» debe estar entre ${min} y ${max}.`, key);
      return parsed;
    },
  };
}

function date(key, label) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || value === '') return '';
      const raw = typeof value === 'string' ? value.trim() : '';
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
      const valid = match && (() => {
        const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
        return parsed.getUTCMonth() === Number(match[2]) - 1 && parsed.getUTCDate() === Number(match[3]);
      })();
      if (!valid) throw validationError(`El campo «${label}» debe ser una fecha válida (AAAA-MM-DD).`, key);
      return raw;
    },
  };
}

function url(key, label) {
  const base = text(key, label, { max: 2000 });
  return {
    key,
    parse(value) {
      const trimmed = base.parse(value);
      if (trimmed === '') return '';
      let protocol = '';
      try {
        protocol = new URL(trimmed).protocol;
      } catch {
        protocol = '';
      }
      if (protocol !== 'http:' && protocol !== 'https:') throw validationError(`El campo «${label}» debe ser una URL http:// o https://.`, key);
      return trimmed;
    },
  };
}

function reference(key, label, table, { required = false } = {}) {
  return {
    key,
    parse(value, db) {
      if (value === undefined || value === null || value === '') {
        if (required) throw validationError(`Selecciona un valor en «${label}».`, key);
        return null;
      }
      if (typeof value !== 'string' || !db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(value)) {
        throw validationError(`El registro seleccionado en «${label}» no existe.`, key);
      }
      return value;
    },
  };
}

function stringList(key, label, { maxItems = 30, maxLength = 60 } = {}) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || value === '') return '[]';
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw validationError(`El campo «${label}» debe ser una lista de textos.`, key);
      const items = parseTestingScope(value);
      if (items.length > maxItems) throw validationError(`El campo «${label}» admite como máximo ${maxItems} valores.`, key);
      if (items.some((item) => item.length > maxLength)) throw validationError(`Cada valor de «${label}» puede tener como máximo ${maxLength} caracteres.`, key);
      return JSON.stringify(items);
    },
  };
}

/** Subset of fixed choices stored as a JSON array in TALENT_PROFILES order (e.g. "Perfil"). */
function choiceList(key, label, allowed) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || value === '') return '[]';
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw validationError(`El campo «${label}» debe ser una lista de valores.`, key);
      const unknown = value.map((item) => item.trim()).filter((item) => item !== '' && !allowed.includes(item));
      if (unknown.length > 0) throw validationError(`El campo «${label}» solo admite: ${allowed.join(', ')}.`, key);
      return JSON.stringify(allowed.filter((item) => value.some((selected) => selected.trim() === item)));
    },
  };
}

/** Boolean checkbox stored as 0/1 (true, 'true', 1 and '1' are true; empty is false). */
function flag(key, label) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || value === '' || value === false || value === 0 || value === '0' || value === 'false') return 0;
      if (value === true || value === 1 || value === '1' || value === 'true') return 1;
      throw validationError(`El campo «${label}» debe ser verdadero o falso.`, key);
    },
  };
}

/**
 * JSON array of objects with fixed keys, stored as text. `item` maps each key to 'text' or
 * 'number' (optionally `{ type, max, required }`); unknown keys are dropped and items whose values
 * are all empty are skipped. With `item = 'text'` the array holds plain strings.
 */
function jsonList(key, label, item, { maxItems = 50 } = {}) {
  const fail = (message) => { throw validationError(`${label}: ${message}`, key); };
  const parseValue = (spec, value, name, index) => {
    const { type = spec, max = 4000, required = false } = typeof spec === 'object' ? spec : {};
    if (type === 'number') {
      if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
        if (required) fail(`la fila ${index + 1} necesita «${name}».`);
        return null;
      }
      const parsed = typeof value === 'number' ? value : parseSpanishNumber(String(value));
      if (parsed === null || !Number.isFinite(parsed) || parsed < 0 || parsed > 100000000) fail(`«${name}» de la fila ${index + 1} debe ser un número positivo.`);
      return parsed;
    }
    if (value !== undefined && value !== null && typeof value !== 'string' && typeof value !== 'number') fail(`«${name}» de la fila ${index + 1} debe ser texto.`);
    const trimmed = String(value ?? '').trim();
    if (trimmed.length > max) fail(`«${name}» de la fila ${index + 1} no puede superar los ${max} caracteres.`);
    if (required && trimmed === '') fail(`la fila ${index + 1} necesita «${name}».`);
    return trimmed;
  };
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || value === '') return '[]';
      if (!Array.isArray(value)) fail('debe ser una lista.');
      if (value.length > maxItems) fail(`como máximo ${maxItems} filas.`);
      const rows = [];
      value.forEach((entry, index) => {
        if (item === 'text') {
          const text = parseValue('text', entry, 'texto', index);
          if (text) rows.push(text);
          return;
        }
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`la fila ${index + 1} no es válida.`);
        const empty = Object.keys(item).every((name) => entry[name] === undefined || entry[name] === null || String(entry[name]).trim() === '');
        if (empty) return;
        rows.push(Object.fromEntries(Object.entries(item).map(([name, spec]) => [name, parseValue(spec, entry[name], name, index)])));
      });
      return JSON.stringify(rows);
    },
  };
}

const parseJsonArray = (value) => {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** Next value of an integer column (max + 1), for append-at-the-end ordering and numeric ids. */
function nextInteger(db, table, column) {
  return Number(db.prepare(`SELECT COALESCE(MAX(CAST(${column} AS INTEGER)), 0) AS value FROM ${table}`).get().value) + 1;
}

/**
 * Many-to-many link of a resource to a master table through a join table. The body carries
 * `key` (array of master ids); records expose `key` and `namesKey` sorted by master name.
 */
function relation(key, namesKey, label, { table, owner, column, master, objectsKey = null }) {
  return {
    key,
    namesKey,
    objectsKey,
    parse(value, db) {
      if (value === undefined || value === null || value === '') return [];
      if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
        throw validationError(`El campo «${label}» debe ser una lista de registros.`, key);
      }
      const ids = [...new Set(value)];
      const lookup = db.prepare(`SELECT id FROM ${master} WHERE id = ?`);
      if (ids.some((id) => !lookup.get(id))) throw validationError(`Alguno de los registros seleccionados en «${label}» no existe.`, key);
      return ids;
    },
    /** Map of owner id → [{ id, name }], for one owner or (without `ownerId`) all of them. */
    load(db, ownerId = null) {
      const details = objectsKey ? `, ${master}.year, ${master}.status` : '';
      const rows = db.prepare(`SELECT ${table}.${owner} AS owner_id, ${master}.id, ${master}.name${details} FROM ${table}
        JOIN ${master} ON ${master}.id = ${table}.${column}
        ${ownerId === null ? '' : `WHERE ${table}.${owner} = ?`} ORDER BY ${master}.name COLLATE NOCASE`).all(...(ownerId === null ? [] : [ownerId]));
      const byOwner = new Map();
      for (const row of rows) {
        const item = objectsKey
          ? { id: row.id, name: row.name, year: row.year, active: row.status === 'active' }
          : { id: row.id, name: row.name };
        byOwner.set(row.owner_id, [...(byOwner.get(row.owner_id) || []), item]);
      }
      return byOwner;
    },
    replace(db, ownerId, ids) {
      db.prepare(`DELETE FROM ${table} WHERE ${owner} = ?`).run(ownerId);
      const insert = db.prepare(`INSERT INTO ${table} (${owner}, ${column}) VALUES (?, ?)`);
      for (const id of ids) insert.run(ownerId, id);
    },
    remove(db, ownerId) {
      db.prepare(`DELETE FROM ${table} WHERE ${owner} = ?`).run(ownerId);
    },
  };
}

const sameIds = (left, right) => left.length === right.length && left.every((id) => right.includes(id));

/** New assignments must be active and current-year; unchanged historical links remain valid. */
function validateAssignableServices(db, serviceIds, ownerId, now, table, ownerColumn) {
  const year = new Date(now).getFullYear();
  const existing = new Set(ownerId
    ? db.prepare(`SELECT service_id FROM ${table} WHERE ${ownerColumn} = ?`).all(ownerId).map((row) => row.service_id)
    : []);
  const find = db.prepare('SELECT id, name, status, year FROM services WHERE id = ?');
  for (const id of serviceIds) {
    if (existing.has(id)) continue;
    const service = find.get(id);
    if (!service || service.status !== 'active') {
      throw validationError('El servicio seleccionado no existe o está inactivo.', 'serviceIds');
    }
    if (service.year !== year) {
      throw validationError(`El servicio «${service.name}» pertenece al ejercicio ${service.year}: solo se pueden asignar servicios activos del ejercicio ${year}.`, 'serviceIds');
    }
  }
}

/** Optional nonnegative EUR value using the app's Spanish decimal format; blank remains NULL. */
function optionalMoney(key, label) {
  return {
    key,
    parse(value) {
      if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
      let parsed;
      if (typeof value === 'number') {
        parsed = value;
        if (!Number.isFinite(parsed) || Math.abs(parsed * 100 - Math.round(parsed * 100)) > 1e-7) {
          throw validationError(`El campo «${label}» debe tener como máximo dos decimales.`, key);
        }
      } else if (typeof value === 'string' && /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value.trim())) {
        const normalized = value.trim().replace(/\./g, '').replace(',', '.');
        parsed = Number(normalized);
      } else {
        throw validationError(`El campo «${label}» debe ser un importe válido con hasta dos decimales.`, key);
      }
      if (!Number.isFinite(parsed) || parsed < 0) throw validationError(`El campo «${label}» debe ser igual o superior a cero.`, key);
      return parsed;
    },
  };
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

const camelCase = (column) => column.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());

function mapRow(row) {
  return Object.fromEntries(Object.entries(row).map(([column, value]) => [camelCase(column), value]));
}

const RESOURCES = {
  talents: {
    table: 'talents',
    entityType: 'talent',
    subject: 'el talento',
    notFound: 'El talento no existe.',
    select: `SELECT talents.*, primary_tower.name AS primary_tower_name FROM talents
      LEFT JOIN towers AS primary_tower ON primary_tower.id = talents.primary_tower_id`,
    // Manual order of "Listado de personas" (POST /api/talents/reorder); ties fall back to the name.
    order: 'ORDER BY talents.sort_order, talents.name COLLATE NOCASE',
    fields: [
      ['name', text('name', 'Nombre', { max: 120, required: true })],
      ['first_name', text('firstName', 'Nombre', { max: 80 })],
      ['last_name', text('lastName', 'Primer apellido', { max: 80 })],
      ['second_last_name', text('secondLastName', 'Segundo apellido', { max: 80 })],
      ['location', text('location', 'Ubicación', { max: 120 })],
      ['category', oneOf('category', 'Categoría', TALENT_CATEGORIES)],
      ['profile', choiceList('profiles', 'Perfil', TALENT_PROFILES)],
      ['level_category', oneOf('levelCategory', 'Nivel - Categoria', TALENT_LEVEL_CATEGORIES)],
      ['role', oneOf('role', 'Rol', TALENT_ROLES)],
      ['primary_tower_id', reference('primaryTowerId', 'Tower principal', 'towers')],
    ],
    relations: [
      relation('lobIds', 'lobNames', 'LoBs', { table: 'talent_lobs', owner: 'talent_id', column: 'lob_id', master: 'lobs' }),
      relation('towerIds', 'towerNames', 'Towers', { table: 'talent_towers', owner: 'talent_id', column: 'tower_id', master: 'towers' }),
    ],
    validate(db, values, id, relations, body = {}) {
      const nameFields = ['firstName', 'lastName', 'secondLastName'];
      if (nameFields.some((field) => Object.hasOwn(body, field))) {
        for (const [field, label] of [['firstName', 'Nombre'], ['lastName', 'Primer apellido']]) {
          if (!String(body[field] ?? '').trim()) throw validationError('Este campo es obligatorio', field);
        }
        const surnames = [values.last_name, values.second_last_name].filter(Boolean).join(', ');
        values.name = surnames ? `${surnames}, ${values.first_name}` : values.first_name;
      }
      const found = db.prepare('SELECT id FROM talents WHERE name = ? COLLATE NOCASE').get(values.name);
      if (found && found.id !== id) throw new HttpError(409, 'duplicate_record', 'Ya existe un talento con ese nombre.', 'name');
      // The main tower (accountable for billability) must be one of the talent's towers.
      const towerIds = relations.towerIds;
      if (towerIds.length > 0 && !values.primary_tower_id) throw validationError('Selecciona la Tower principal entre las towers del talento.', 'primaryTowerId');
      if (values.primary_tower_id && !towerIds.includes(values.primary_tower_id)) {
        throw validationError('La Tower principal debe ser una de las towers del talento.', 'primaryTowerId');
      }
    },
    deleteChecks: [
      ['SELECT COUNT(*) AS count FROM talent_skills WHERE talent_id = $id', 'competencia', 'competencias'],
      ['SELECT COUNT(*) AS count FROM assignments WHERE talent_id = $id', 'asignación', 'asignaciones'],
      ['SELECT COUNT(*) AS count FROM training_plan WHERE talent_id = $id', 'fila del plan de formación', 'filas del plan de formación'],
      ['SELECT COUNT(*) AS count FROM performance_reviews WHERE talent_id = $id', 'objetivo de evaluación de desempeño', 'objetivos de evaluación de desempeño'],
      ['SELECT COUNT(*) AS count FROM delivery_projects WHERE talent_id = $id', 'proyecto', 'proyectos'],
      ['SELECT COUNT(*) AS count FROM talent_certifications WHERE talent_id = $id', 'certificación', 'certificaciones'],
    ],
    insertDefaults: (db) => ({ sort_order: nextInteger(db, 'talents', 'sort_order') }),
    describe: (row) => row.name,
    // `profile` holds a JSON array; the API exposes it as `profiles`.
    map: ({ profile, ...record }) => ({ ...record, profiles: parseTalentProfiles(profile) }),
  },
  'activity-catalog': {
    table: 'activity_catalog',
    entityType: 'activity',
    subject: 'la actividad',
    notFound: 'La actividad no existe.',
    select: 'SELECT activity_catalog.* FROM activity_catalog',
    order: 'ORDER BY activity_catalog.sort_order, activity_catalog.name',
    // l1..l7 keep the raw cell text: ✅ required, ⚪ optional, other text a specific role, '' not applicable.
    fields: [
      ['name', text('name', 'Actividad (competencia)', { max: 200, required: true })],
      ['category', text('category', 'Competencia - Categoría', { max: 120 })],
      ...CAREER_LEVELS.map((level) => [level.toLowerCase(), text(level.toLowerCase(), level, { max: 120 })]),
    ],
    // Seeded ids are the catalog's numeric "ID" column, so new activities continue that sequence.
    newId: (db) => String(nextInteger(db, 'activity_catalog', 'id')),
    insertDefaults: (db) => ({ sort_order: nextInteger(db, 'activity_catalog', 'sort_order') }),
    deleteChecks: [
      ['SELECT COUNT(*) AS count FROM talent_skills WHERE activity_id = $id', 'competencia de talento', 'competencias de talento'],
    ],
    describe: (row) => row.name,
    map: (record) => ({ ...record, levels: Object.fromEntries(CAREER_LEVELS.map((level) => [level, record[level.toLowerCase()] ?? ''])) }),
  },
  'talent-skills': {
    table: 'talent_skills',
    entityType: 'talent_skill',
    subject: 'la competencia',
    notFound: 'La competencia no existe.',
    select: `SELECT talent_skills.*, talents.name AS talent_name, activity_catalog.name AS activity_name,
        activity_catalog.category AS activity_category
      FROM talent_skills JOIN talents ON talents.id = talent_skills.talent_id
      LEFT JOIN activity_catalog ON activity_catalog.id = talent_skills.activity_id`,
    order: 'ORDER BY talents.name COLLATE NOCASE, activity_catalog.sort_order, activity_catalog.name',
    fields: [
      ['talent_id', reference('talentId', 'Persona', 'talents', { required: true })],
      ['activity_id', reference('activityId', 'Actividad (competencia)', 'activity_catalog', { required: true })],
      ['current_level', number('currentLevel', 'Nivel actual', { min: 1, max: 4, required: true, integer: true })],
      ['target_level', number('targetLevel', 'Nivel objetivo', { min: 1, max: 4, integer: true })],
      ['certificate', text('certificate', 'Certificado', { max: 200 })],
      ['comment', text('comment', 'Comentario', { max: 2000 })],
      ['career_level', oneOf('careerLevel', 'Nivel', CAREER_LEVELS)],
    ],
    validate(db, values, id) {
      const found = db.prepare('SELECT id FROM talent_skills WHERE talent_id = ? AND activity_id = ?').get(values.talent_id, values.activity_id);
      if (found && found.id !== id) throw new HttpError(409, 'duplicate_record', 'Esta persona ya tiene registrada esa actividad.', 'activityId');
      // "Nivel" must be one the activity has configured in the catalog. Rows saved before this rule
      // keep their level while neither the level nor the activity changes.
      if (!values.career_level) return;
      const stored = id ? db.prepare('SELECT activity_id, career_level FROM talent_skills WHERE id = ?').get(id) : null;
      if (stored && stored.activity_id === values.activity_id && stored.career_level === values.career_level) return;
      const activity = db.prepare('SELECT * FROM activity_catalog WHERE id = ?').get(values.activity_id);
      if (!String(activity?.[values.career_level.toLowerCase()] ?? '').trim()) {
        throw validationError(`El nivel ${values.career_level} no está configurado para la actividad seleccionada.`, 'careerLevel');
      }
    },
    deleteChecks: [],
    describe: (row) => row.activity_name || row.activity_id,
  },
  assignments: {
    table: 'assignments',
    entityType: 'assignment',
    subject: 'la asignación',
    notFound: 'La asignación no existe.',
    select: `SELECT assignments.*, talents.name AS talent_name, towers.name AS tower_name, lobs.name AS lob_name, clients.name AS client_name
      FROM assignments JOIN talents ON talents.id = assignments.talent_id
      LEFT JOIN towers ON towers.id = assignments.tower_id LEFT JOIN lobs ON lobs.id = assignments.lob_id
      LEFT JOIN clients ON clients.id = assignments.client_id`,
    order: 'ORDER BY talents.name COLLATE NOCASE, assignments.created_at',
    fields: [
      ['talent_id', reference('talentId', 'Talento', 'talents', { required: true })],
      ['tower_id', reference('towerId', 'Tower', 'towers')],
      ['lob_id', reference('lobId', 'LoB', 'lobs')],
      ['client_id', reference('clientId', 'Cliente', 'clients')],
      ['percentage', number('percentage', '% asignación', { min: 0, max: Infinity, required: true })],
      ['start_date', date('startDate', 'Fecha inicio')],
      ['end_date', date('endDate', 'Fecha fin')],
      // Reversible completion marker; independent of the optional start/end dates.
      ['completed_date', date('completedDate', 'Fecha de finalización')],
    ],
    validate(db, values, id) {
      if (values.start_date && values.end_date && values.end_date < values.start_date) {
        throw validationError('La fecha fin no puede ser anterior a la fecha inicio.', 'endDate');
      }
      const existing = db.prepare('SELECT id, talent_id, percentage, start_date, end_date, completed_date FROM assignments WHERE talent_id = ?').all(values.talent_id);
      if (assignmentCapacityExceeded(existing, values, id)) {
        throw new HttpError(422, 'assignment_capacity_exceeded', 'La asignación supera el 100 % de dedicación en fechas coincidentes.', 'percentage');
      }
    },
    deleteChecks: [],
    describe: (row) => row.talent_name,
  },
  'performance-reviews': {
    table: 'performance_reviews',
    entityType: 'performance_review',
    subject: 'el objetivo',
    notFound: 'El objetivo de evaluación de desempeño no existe.',
    select: `SELECT performance_reviews.*, talents.name AS talent_name
      FROM performance_reviews JOIN talents ON talents.id = performance_reviews.talent_id`,
    order: 'ORDER BY performance_reviews.year DESC, talents.name COLLATE NOCASE, performance_reviews.created_at',
    fields: [
      ['talent_id', reference('talentId', 'Talento', 'talents', { required: true })],
      ['year', number('year', 'Año', { min: 2000, max: 2100, required: true, integer: true })],
      ['objective', text('objective', 'Objetivo', { max: 1000, required: true })],
      ['status', oneOf('status', 'Estado', PERFORMANCE_STATUSES)],
      ['result_comment', text('resultComment', 'Comentario del resultado', { max: PERFORMANCE_RESULT_COMMENT_MAX })],
      // Parsed and exposed through the API, but every write is derived from the status transition.
      ['result_date', date('resultDate', 'Fecha del resultado')],
      ['link_title', text('linkTitle', 'Título del enlace', { max: 200 })],
      ['link_url', url('linkUrl', 'Enlace')],
      ['notes', text('notes', 'Notas', { max: 2000 })],
    ],
    /**
     * Stamps the result date on the transition into a terminal status ("Cumplido" or
     * "No cumplido", also on create) and keeps it otherwise. The client cannot set it.
     */
    validate(db, values, id, _relations, _body, now) {
      if (!values.status) values.status = DEFAULT_PERFORMANCE_STATUS;
      const terminal = values.status === 'Cumplido' || values.status === 'No cumplido';
      if (id) {
        const stored = db.prepare('SELECT status, result_date FROM performance_reviews WHERE id = ?').get(id);
        values.result_date = stored?.result_date ?? '';
        if (terminal && (stored?.status !== values.status || !values.result_date)) values.result_date = serverDate(now);
      } else {
        values.result_date = terminal ? serverDate(now) : '';
      }
    },
    // A create body may carry `objectives: [{ objective, status?, linkTitle?, linkUrl?, notes? }]`
    // with the shared talentId/year: each item becomes one row, all in one transaction.
    batchKey: 'objectives',
    batchLabel: 'Objetivo',
    batchSharedKeys: ['talentId', 'year'],
    // Notes and actions belong to this objective, even when it is deleted from a grouped row.
    ownedEntityType: 'performance_review',
    deleteChecks: [],
    describe: (row) => row.objective,
  },
  'training-catalog': {
    table: 'training_catalog',
    entityType: 'training_course',
    subject: 'la formación',
    notFound: 'La formación no existe.',
    select: 'SELECT training_catalog.* FROM training_catalog',
    order: 'ORDER BY training_catalog.name COLLATE NOCASE',
    fields: [
      ['name', text('name', 'Formación', { max: 200, required: true })],
      ['family', text('family', 'Familia', { max: 120 })],
      ['istqb_category', text('istqbCategory', 'Categoría ISTQB', { max: 120 })],
      ['types', text('types', 'Tipos', { max: 120 })],
      ['provider', text('provider', 'Proveedor', { max: 120 })],
      ['level', text('level', 'Nivel', { max: 120 })],
      ['estimated_hours', number('estimatedHours', 'Horas estimadas')],
      ['url', url('url', 'Enlace')],
      ['validity_months', number('validityMonths', 'Vigencia/Meses', { max: 600, integer: true })],
      ['no_expiry', flag('noExpiry', 'No expira')],
      ['description', text('description', 'Descripción', { max: 4000 })],
      ['approx_price', number('approxPrice', 'Precio aprox', { max: 10000000 })],
    ],
    /** "No expira" wins over the validity: a certification that never expires has no months. */
    validate(db, values) {
      if (values.no_expiry) values.validity_months = null;
    },
    deleteChecks: [
      ['SELECT COUNT(*) AS count FROM training_plan WHERE course_id = $id', 'fila del plan de formación', 'filas del plan de formación'],
      ['SELECT COUNT(*) AS count FROM talent_certifications WHERE course_id = $id', 'certificación de talento', 'certificaciones de talento'],
    ],
    describe: (row) => row.name,
    map: (record) => ({ ...record, noExpiry: Boolean(record.noExpiry) }),
  },
  'talent-certifications': {
    table: 'talent_certifications',
    entityType: 'talent_certification',
    subject: 'la certificación',
    notFound: 'La certificación del talento no existe.',
    select: `SELECT talent_certifications.*, talents.name AS talent_name, training_catalog.name AS course_name,
        training_catalog.istqb_category AS course_category, training_catalog.validity_months AS validity_months,
        training_catalog.no_expiry AS no_expiry
      FROM talent_certifications JOIN talents ON talents.id = talent_certifications.talent_id
      JOIN training_catalog ON training_catalog.id = talent_certifications.course_id`,
    order: 'ORDER BY talents.name COLLATE NOCASE, training_catalog.name COLLATE NOCASE',
    fields: [
      ['talent_id', reference('talentId', 'Talento', 'talents', { required: true })],
      ['course_id', reference('courseId', 'Certificación', 'training_catalog', { required: true })],
      ['status', oneOf('status', 'Estado', CERTIFICATION_STATUSES)],
      ['obtained_date', date('obtainedDate', 'Fecha de obtención')],
      ['renewal_date', date('renewalDate', 'Fecha de renovación')],
      // Separate from `status`: finishing a renewal does not introduce a new status value.
      ['completed_date', date('completedDate', 'Fecha de finalización')],
      ['obtained_year', number('obtainedYear', 'Año', { min: 2000, max: 2100, integer: true })],
      ['notes', text('notes', 'Notas', { max: 2000 })],
    ],
    validate(db, values, id) {
      if (!values.status) values.status = DEFAULT_CERTIFICATION_STATUS;
      // The date's year wins over a separately typed year.
      if (values.obtained_date) values.obtained_year = Number(values.obtained_date.slice(0, 4));
      const found = db.prepare('SELECT id FROM talent_certifications WHERE talent_id = ? AND course_id = ?').get(values.talent_id, values.course_id);
      if (found && found.id !== id) throw new HttpError(409, 'duplicate_record', 'Este talento ya tiene registrada esa certificación.', 'courseId');
    },
    deleteChecks: [],
    describe: (row) => `${row.talent_name} · ${row.course_name}`,
    map: (record) => ({ ...record, noExpiry: Boolean(record.noExpiry) }),
  },
  'training-strategies': {
    table: 'training_strategies',
    entityType: 'training_strategy',
    subject: 'la estrategia',
    notFound: 'La estrategia de formación no existe.',
    select: 'SELECT training_strategies.* FROM training_strategies',
    order: 'ORDER BY training_strategies.year DESC',
    fields: [
      ['year', number('year', 'Año', { min: 2000, max: 2100, required: true, integer: true })],
      ['title', text('title', 'Título', { max: 200 })],
      ['business_case', jsonList('businessCase', 'Caso de negocio', { concept: { type: 'text', max: 200, required: true }, detail: { type: 'text', max: 4000 } })],
      ['investment_lines', jsonList('investmentLines', 'Plan de inversión', { line: { type: 'text', max: 200, required: true }, priority: { type: 'text', max: 120 }, unitPrice: 'number', vouchers: 'number' })],
      ['investment_note', text('investmentNote', 'Nota del plan de inversión', { max: 4000 })],
      ['category_targets', jsonList('categoryTargets', 'Objetivos por categoría', { category: { type: 'text', max: 120, required: true }, target: 'number' })],
      ['strategic_axes', jsonList('strategicAxes', 'Ejes estratégicos', { axis: { type: 'text', max: 200, required: true }, decision: { type: 'text', max: 500 } })],
      ['conclusions', jsonList('conclusions', 'Conclusiones', 'text')],
    ],
    validate(db, values, id) {
      const found = db.prepare('SELECT id FROM training_strategies WHERE year = ?').get(values.year);
      if (found && found.id !== id) throw new HttpError(409, 'duplicate_record', 'Ya existe una estrategia de formación para ese año.', 'year');
    },
    deleteChecks: [],
    describe: (row) => `${row.year}`,
    map: (record) => ({
      ...record,
      businessCase: parseJsonArray(record.businessCase),
      investmentLines: parseJsonArray(record.investmentLines),
      categoryTargets: parseJsonArray(record.categoryTargets),
      strategicAxes: parseJsonArray(record.strategicAxes),
      conclusions: parseJsonArray(record.conclusions),
    }),
  },
  'training-plan': {
    table: 'training_plan',
    entityType: 'training_plan',
    subject: 'la fila del plan',
    notFound: 'La fila del plan de formación no existe.',
    select: `SELECT training_plan.*, talents.name AS talent_name, training_catalog.name AS catalog_course_name,
        training_catalog.types AS catalog_course_types, training_catalog.istqb_category AS catalog_course_category
      FROM training_plan JOIN talents ON talents.id = training_plan.talent_id
      LEFT JOIN training_catalog ON training_catalog.id = training_plan.course_id`,
    order: 'ORDER BY talents.name COLLATE NOCASE, training_plan.start_date, training_plan.created_at',
    fields: [
      ['talent_id', reference('talentId', 'Persona', 'talents', { required: true })],
      ['task', text('task', 'Tarea', { max: 200 })],
      ['course_id', reference('courseId', 'Curso/Certificado', 'training_catalog')],
      ['course_name', text('courseName', 'Curso/Certificado', { max: 200 })],
      ['family', text('family', 'Familia', { max: 120 })],
      ['estimated_hours', number('estimatedHours', 'Horas estimadas')],
      ['dedicated_hours', number('dedicatedHours', 'Horas dedicadas totales')],
      ['progress', number('progress', 'Avance', { max: 1000 })],
      ['status', text('status', 'Estado', { max: 60 })],
      ['start_date', date('startDate', 'Fecha inicio')],
      ['planned_end_date', date('plannedEndDate', 'Fecha fin prevista')],
      ['actual_end_date', date('actualEndDate', 'Fecha fin real')],
      ['evidence', text('evidence', 'Evidencia', { max: 2000 })],
      ['next_step', text('nextStep', 'Próximo paso', { max: 2000 })],
      ['expiry_date', date('expiryDate', 'Fecha de caducidad')],
    ],
    /** A catalog course wins and its name is snapshotted; otherwise the free-text name is required. */
    validate(db, values) {
      if (values.course_id) {
        values.course_name = db.prepare('SELECT name FROM training_catalog WHERE id = ?').get(values.course_id).name;
      } else if (!values.course_name) {
        throw validationError('Selecciona un curso del catálogo o escribe su nombre.', 'courseName');
      }
    },
    deleteChecks: [],
    describe: (row) => row.course_name,
    map: (record) => ({ ...record, courseLabel: record.catalogCourseName || record.courseName }),
  },
  projects: {
    table: 'projects',
    entityType: 'project',
    subject: 'el proyecto',
    notFound: 'El proyecto no existe.',
    select: 'SELECT projects.* FROM projects',
    order: 'ORDER BY projects.application_name COLLATE NOCASE',
    fields: [
      ['code', text('code', 'ID', { max: 60 })],
      ['application_name', text('applicationName', 'Nombre de la aplicación', { max: 200, required: true })],
      ['version', text('version', 'Versión', { max: 60 })],
      ['client', text('client', 'Cliente', { max: 200 })],
      ['naq', normalizedText('naq', 'NAQ', normalizeNaq, { max: 60 })],
      ['project_type', text('projectType', 'Tipo de proyecto', { max: 120 })],
      ['delivery_target', normalizedText('deliveryTarget', 'Objetivo de delivery', normalizeDeliveryTarget, { max: 120 })],
      ['testing_scope', stringList('testingScope', 'Alcance de pruebas')],
      ['qa_service_type', text('qaServiceType', 'Tipo de servicio QA', { max: 120 })],
      ['phase', text('phase', 'Fase', { max: 120 })],
      ['risk_level', text('riskLevel', 'Nivel de riesgo', { max: 60 })],
      ['automation', text('automation', 'Automatización', { max: 120 })],
      ['status', text('status', 'Estado', { max: 120 })],
      ['project_url', url('projectUrl', 'URL del proyecto')],
      ['project_url_text', text('projectUrlText', 'Texto del enlace', { max: 200 })],
      ['qa_owner', text('qaOwner', 'Responsable QA', { max: 200 })],
      ['qa_entry_date', date('qaEntryDate', 'Fecha de entrada QA')],
      ['target_release_date', date('targetReleaseDate', 'Fecha objetivo de release')],
      ['comments', text('comments', 'Comentarios', { max: 4000 })],
      ['created_date', date('createdDate', 'Fecha de creación')],
      ['attachments', text('attachments', 'Adjuntos', { max: 500 })],
    ],
    relations: [
      relation('serviceIds', 'serviceNames', 'Servicios', { table: 'project_services', owner: 'project_id', column: 'service_id', master: 'services', objectsKey: 'services' }),
    ],
    validate(db, _values, id, relations, _body, now) {
      validateAssignableServices(db, relations.serviceIds, id, now, 'project_services', 'project_id');
    },
    deleteChecks: [],
    describe: (row) => row.application_name,
    map: (record) => ({ ...record, testingScope: parseTestingScope(record.testingScope) }),
  },
  'delivery-projects': {
    table: 'delivery_projects',
    entityType: 'delivery_project',
    subject: 'el proyecto',
    notFound: 'El proyecto no existe.',
    select: `SELECT delivery_projects.*, clients.name AS client_name, towers.name AS tower_name, talents.name AS talent_name
        , opportunities.number AS opportunity_number, opportunities.title AS opportunity_title
      FROM delivery_projects LEFT JOIN clients ON clients.id = delivery_projects.client_id
      LEFT JOIN towers ON towers.id = delivery_projects.tower_id LEFT JOIN talents ON talents.id = delivery_projects.talent_id
      LEFT JOIN opportunities ON opportunities.id = delivery_projects.opportunity_id`,
    order: 'ORDER BY delivery_projects.name COLLATE NOCASE, delivery_projects.created_at',
    fields: [
      ['name', text('name', 'Nombre', { max: 200, required: true })],
      ['client_id', reference('clientId', 'Cliente', 'clients', { required: true })],
      ['tower_id', reference('towerId', 'Tower', 'towers')],
      ['talent_id', reference('talentId', 'Responsable', 'talents')],
      ['opportunity_id', reference('opportunityId', 'Oportunidad', 'opportunities')],
      ['sold_amount', optionalMoney('soldAmount', 'Importe vendido')],
      ['actual_cost', optionalMoney('actualCost', 'Coste real')],
      ['delivery_type', oneOf('deliveryType', 'Tipo de delivery', DELIVERY_TYPES)],
      ['status', oneOf('status', 'Estado', DELIVERY_PROJECT_STATUSES)],
      ['start_date', date('startDate', 'Fecha inicio')],
      ['end_date', date('endDate', 'Fecha fin')],
      ['description', text('description', 'Descripción', { max: 4000 })],
      ['next_action_date', date('nextActionDate', 'Fecha próxima acción')],
    ],
    relations: [
      relation('serviceIds', 'serviceNames', 'Servicios', { table: 'delivery_project_services', owner: 'delivery_project_id', column: 'service_id', master: 'services', objectsKey: 'services' }),
    ],
    validate(db, values, id, relations, body, now) {
      if (!values.status) values.status = DEFAULT_DELIVERY_PROJECT_STATUS;
      if (values.start_date && values.end_date && values.end_date < values.start_date) {
        throw validationError('La fecha fin no puede ser anterior a la fecha inicio.', 'endDate');
      }
      // While a pending dated action exists, its earliest due date wins over stale form values.
      if (id && Object.hasOwn(body || {}, 'nextActionDate')) {
        const rows = db.prepare("SELECT due_date FROM record_actions WHERE entity_type = 'delivery_project' AND entity_id = ? AND kind = 'action' AND status = 'pending'").all(id);
        const derived = earliestPendingDueDate(rows.map((row) => ({ kind: 'action', status: 'pending', dueDate: row.due_date })));
        if (derived) values.next_action_date = derived;
      }
      validateAssignableServices(db, relations.serviceIds, id, now, 'delivery_project_services', 'delivery_project_id');
    },
    // "Enlaces": the shared Workspace links (workspace_links.entity_type).
    linkEntityType: 'delivery_project',
    // Notes, actions, milestones and comments belong only to this project.
    ownedEntityType: 'delivery_project',
    deleteChecks: [],
    describe: (row) => row.name,
  },
};

/**
 * `loaded` is `[[relation, Map(ownerId → [{ id, name }])]]` from loadRelations; `links` (resources
 * with `linkEntityType`) is a Map(ownerId → Workspace links).
 */
function toRecord(resource, row, loaded = [], links = null) {
  const record = mapRow(row);
  for (const [rel, byOwner] of loaded) {
    const items = byOwner.get(row.id) || [];
    record[rel.key] = items.map((item) => item.id);
    record[rel.namesKey] = items.map((item) => item.name);
    if (rel.objectsKey) record[rel.objectsKey] = items;
  }
  if (resource.linkEntityType) record.links = links?.get(row.id) || [];
  return resource.map ? resource.map(record) : record;
}

function loadRelations(db, resource, ownerId = null) {
  return (resource.relations || []).map((rel) => [rel, rel.load(db, ownerId)]);
}

function getRow(db, resource, id) {
  return db.prepare(`${resource.select} WHERE ${resource.table}.id = ?`).get(id);
}

function getRecord(db, resource, id) {
  const links = resource.linkEntityType ? new Map([[id, loadWorkspaceLinks(db, resource.linkEntityType, id)]]) : null;
  return toRecord(resource, getRow(db, resource, id), loadRelations(db, resource, id), links);
}

function appendEvent(db, resource, { id, user, action, detail = {}, now }) {
  db.prepare('INSERT INTO entity_events (entity_type, entity_id, user_id, user_name, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(resource.entityType, id, user?.id ?? null, user?.name ?? 'Sistema', action, JSON.stringify(detail), now);
}

function listResource(ctx, req, res, resource) {
  const user = requireUser(ctx, req);
  const rows = ctx.db.prepare(`${resource.select} ${resource.order}`).all();
  const visibleRows = rows.filter((row) => resource.scopeModules
    ? isRecordInAnyScope(ctx.db, user, resource.scopeModules, resource.entityType, row.id)
    : isRecordInScope(ctx.db, user, resource.moduleId, resource.entityType, row.id));
  const loaded = loadRelations(ctx.db, resource);
  const links = resource.linkEntityType ? loadWorkspaceLinksByEntity(ctx.db, resource.linkEntityType) : null;
  sendJson(res, 200, { records: visibleRows.map((row) => toRecord(resource, row, loaded, links)) });
}

/** Parses, validates and inserts one record inside the caller's transaction; returns its id. */
function insertRecord(db, resource, body, { user, now }) {
  const id = resource.newId ? resource.newId(db) : randomUUID();
  const values = {};
  for (const [column, parser] of resource.fields) values[column] = parser.parse(body[parser.key], db);
  const relations = Object.fromEntries((resource.relations || []).map((rel) => [rel.key, rel.parse(body[rel.key], db)]));
  const links = resource.linkEntityType ? parseWorkspaceLinks(body.links) : [];
  resource.validate?.(db, values, null, relations, body, now);
  Object.assign(values, resource.insertDefaults?.(db) || {});
  const columns = ['id', ...Object.keys(values), 'created_at', 'updated_at'];
  db.prepare(`INSERT INTO ${resource.table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(id, ...Object.values(values), now, now);
  for (const rel of resource.relations || []) rel.replace(db, id, relations[rel.key]);
  if (resource.linkEntityType) replaceWorkspaceLinks(db, resource.linkEntityType, id, links, user, now);
  appendEvent(db, resource, { id, user, action: 'created', now });
  assertRecordInScope(db, user, resource.moduleId, resource.entityType, id, resource.notFound);
  return id;
}

const MAX_BATCH_ITEMS = 50;

async function createResource(ctx, req, res, resource) {
  const user = requireUser(ctx, req);
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  const batch = resource.batchKey && Object.hasOwn(body, resource.batchKey) ? body[resource.batchKey] : null;
  if (batch === null) {
    const id = withTransaction(ctx.db, () => insertRecord(ctx.db, resource, body, { user, now }));
    sendJson(res, 201, { record: getRecord(ctx.db, resource, id) });
    return;
  }
  // Batch create: every item shares the body's other fields; one failing item rolls back all.
  const { batchKey, batchLabel } = resource;
  if (!Array.isArray(batch) || batch.length === 0 || batch.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw validationError(`Añade al menos un ${batchLabel.toLowerCase()}.`, batchKey);
  }
  if (batch.length > MAX_BATCH_ITEMS) throw validationError(`Como máximo ${MAX_BATCH_ITEMS} registros a la vez.`, batchKey);
  const { [batchKey]: _items, ...shared } = body;
  const ids = withTransaction(ctx.db, () => batch.map((item, index) => {
    try {
      return insertRecord(ctx.db, resource, { ...shared, ...item }, { user, now });
    } catch (error) {
      // Item-level errors name their position, e.g. "Objetivo 2: El campo «Objetivo» es obligatorio.".
      const itemField = error instanceof HttpError && error.status === 400 && error.field && !resource.batchSharedKeys.includes(error.field);
      if (itemField) {
        throw new HttpError(400, error.code, `${batchLabel} ${index + 1}: ${error.message}`, batchKey);
      }
      throw error;
    }
  }));
  sendJson(res, 201, { records: ids.map((id) => getRecord(ctx.db, resource, id)) });
}

async function updateResource(ctx, req, res, resource, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const body = await readJson(req);
  const now = ctx.now().toISOString();
  withTransaction(ctx.db, () => {
    const existing = ctx.db.prepare(`SELECT * FROM ${resource.table} WHERE id = ?`).get(id);
    if (!existing) throw new HttpError(404, 'not_found', resource.notFound);
    assertRecordInScope(ctx.db, user, resource.moduleId, resource.entityType, id, resource.notFound);
    const merged = { ...existing };
    for (const [column, parser] of resource.fields) {
      if (Object.hasOwn(body, parser.key)) merged[column] = parser.parse(body[parser.key], ctx.db);
    }
    // Relations missing from the body keep their stored ids (partial update).
    const relations = {};
    const changedRelations = [];
    for (const rel of resource.relations || []) {
      const stored = (rel.load(ctx.db, id).get(id) || []).map((item) => item.id);
      relations[rel.key] = Object.hasOwn(body, rel.key) ? rel.parse(body[rel.key], ctx.db) : stored;
      if (!sameIds(relations[rel.key], stored)) changedRelations.push(rel);
    }
    // Links missing from the body are kept; present ones replace the stored list when they differ.
    const nextLinks = resource.linkEntityType && Object.hasOwn(body, 'links') ? parseWorkspaceLinks(body.links) : null;
    const linksChanged = nextLinks !== null && !sameWorkspaceLinks(nextLinks, loadWorkspaceLinks(ctx.db, resource.linkEntityType, id));
    resource.validate?.(ctx.db, merged, id, relations, body, now);
    const changed = resource.fields.map(([column]) => column).filter((column) => merged[column] !== existing[column]);
    if (changed.length === 0 && changedRelations.length === 0 && !linksChanged) return;
    ctx.db.prepare(`UPDATE ${resource.table} SET ${changed.map((column) => `${column} = ?, `).join('')}updated_at = ? WHERE id = ?`)
      .run(...changed.map((column) => merged[column]), now, id);
    for (const rel of changedRelations) rel.replace(ctx.db, id, relations[rel.key]);
    if (linksChanged) replaceWorkspaceLinks(ctx.db, resource.linkEntityType, id, nextLinks, user, now);
    assertRecordInScope(ctx.db, user, resource.moduleId, resource.entityType, id, resource.notFound);
    const fields = [...changed.map(camelCase), ...changedRelations.map((rel) => rel.key), ...(linksChanged ? ['links'] : [])];
    appendEvent(ctx.db, resource, { id, user, action: 'updated', detail: { fields }, now });
  });
  sendJson(res, 200, { record: getRecord(ctx.db, resource, id) });
}

/**
 * Relations that block deleting a record, from its `deleteChecks`: `[{ count, label, text }]`
 * (only non-zero counts), plus the full Spanish explanation in `message` ('' when none).
 */
function collectDeleteLinks(db, resource, row) {
  const links = [];
  for (const [sql, singular, plural] of resource.deleteChecks) {
    const count = Number(db.prepare(sql).get({ id: row.id })?.count ?? 0);
    if (count > 0) links.push({ count, label: plural, text: `${count} ${count === 1 ? singular : plural}` });
  }
  const message = links.length > 0
    ? `No se puede eliminar ${resource.subject} «${resource.describe(row)}»: tiene vínculos con ${joinSpanish(links.map((link) => link.text))}.`
    : '';
  return { links, message };
}

function deleteResource(ctx, req, res, resource, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  withTransaction(ctx.db, () => {
    const row = getRow(ctx.db, resource, id);
    if (!row) throw new HttpError(404, 'not_found', resource.notFound);
    assertRecordInScope(ctx.db, user, resource.moduleId, resource.entityType, id, resource.notFound);
    const { links, message } = collectDeleteLinks(ctx.db, resource, row);
    if (links.length > 0) throw new HttpError(409, `${resource.entityType}_in_use`, message);
    ctx.db.prepare('DELETE FROM entity_events WHERE entity_type = ? AND entity_id = ?').run(resource.entityType, id);
    if (resource.ownedEntityType) {
      const type = resource.ownedEntityType;
      ctx.db.prepare('DELETE FROM record_action_comments WHERE action_id IN (SELECT id FROM record_actions WHERE entity_type = ? AND entity_id = ?)').run(type, id);
      ctx.db.prepare('DELETE FROM record_actions WHERE entity_type = ? AND entity_id = ?').run(type, id);
      ctx.db.prepare('DELETE FROM project_milestones WHERE project_id = ?').run(id);
      ctx.db.prepare('DELETE FROM entity_comments WHERE entity_type = ? AND entity_id = ?').run(type, id);
      ctx.db.prepare('DELETE FROM notifications WHERE entity_type = ? AND entity_id = ?').run(type, id);
    }
    for (const rel of resource.relations || []) rel.remove(ctx.db, id);
    if (resource.linkEntityType) deleteWorkspaceLinks(ctx.db, resource.linkEntityType, id);
    ctx.db.prepare(`DELETE FROM ${resource.table} WHERE id = ?`).run(id);
  });
  sendJson(res, 200, { deleted: true });
}

/** `GET /api/<resource>/<id>/links`: what would block deleting the record, before asking to confirm. */
function getDeleteLinks(ctx, req, res, resource, rawId) {
  const user = requireUser(ctx, req);
  const id = decodeId(rawId);
  const row = getRow(ctx.db, resource, id);
  if (!row) throw new HttpError(404, 'not_found', resource.notFound);
  if (resource.scopeModules) assertRecordInAnyScope(ctx.db, user, resource.scopeModules, resource.entityType, id, 'view', resource.notFound);
  else assertRecordInScope(ctx.db, user, resource.moduleId, resource.entityType, id, resource.notFound);
  const { links, message } = collectDeleteLinks(ctx.db, resource, row);
  sendJson(res, 200, { blocked: links.length > 0, links, message });
}

/**
 * `POST /api/talents/reorder` with `{ ids }`: the manual order of "Listado de personas". Listed
 * talents take positions 1..n in that order; unlisted ones keep their relative order after them.
 * Only `sort_order` changes (no other column, no `updated_at`, no history event).
 */
async function reorderTalents(ctx, req, res) {
  const user = requireUser(ctx, req);
  const body = await readJson(req);
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || id === '') || new Set(ids).size !== ids.length) {
    throw validationError('El orden debe ser una lista de talentos sin repetir.', 'ids');
  }
  const order = withTransaction(ctx.db, () => {
    const current = ctx.db.prepare('SELECT id, sort_order FROM talents ORDER BY sort_order, name COLLATE NOCASE').all()
      .filter((row) => isRecordInScope(ctx.db, user, 'people', 'talent', row.id));
    const known = new Set(current.map((row) => row.id));
    if (ids.some((id) => !known.has(id))) throw validationError('Alguno de los talentos indicados no existe.', 'ids');
    const listed = new Set(ids);
    const next = [...ids, ...current.map((row) => row.id).filter((id) => !listed.has(id))];
    const stored = new Map(current.map((row) => [row.id, row.sort_order]));
    const update = ctx.db.prepare('UPDATE talents SET sort_order = ? WHERE id = ?');
    next.forEach((id, index) => { if (stored.get(id) !== index + 1) update.run(index + 1, id); });
    return next;
  });
  sendJson(res, 200, { ids: order });
}

const RESOURCE_NAMES = Object.keys(RESOURCES).join('|');
const RESOURCE_MODULES = {
  talents: 'people', 'activity-catalog': 'people', 'talent-skills': 'people', assignments: 'people',
  'performance-reviews': 'performance', 'training-catalog': 'training', 'talent-certifications': 'training',
  'training-strategies': 'training', 'training-plan': 'training', projects: 'projects', 'delivery-projects': 'projects',
};
const RESOURCE_SCOPE_MODULES = { talents: ['people', 'training', 'performance', 'projects'] };
const scopedResource = (key) => ({ ...RESOURCES[key], moduleId: RESOURCE_MODULES[key], scopeModules: RESOURCE_SCOPE_MODULES[key] });
const COLLECTION_PATTERN = new RegExp(`^/api/(${RESOURCE_NAMES})$`);
const ITEM_PATTERN = new RegExp(`^/api/(${RESOURCE_NAMES})/([^/]+)$`);
const LINKS_PATTERN = new RegExp(`^/api/(${RESOURCE_NAMES})/([^/]+)/links$`);

/**
 * Routes the People/Proyectos endpoints. Returns the handler's promise, or null when the path
 * is not one of them (the caller then keeps routing). CSRF is checked by the caller.
 */
export function routeOperationsApi(ctx, req, res, pathname) {
  if (pathname === '/api/talents/reorder') {
    if (req.method !== 'POST') return rejectMethod(res, 'POST');
    return reorderTalents(ctx, req, res);
  }
  const links = LINKS_PATTERN.exec(pathname);
  if (links) {
    if (req.method !== 'GET') return rejectMethod(res, 'GET');
    return Promise.resolve(getDeleteLinks(ctx, req, res, scopedResource(links[1]), links[2]));
  }
  const collection = COLLECTION_PATTERN.exec(pathname);
  if (collection) {
    const resource = scopedResource(collection[1]);
    if (req.method === 'GET') return Promise.resolve(listResource(ctx, req, res, resource));
    if (req.method === 'POST') return createResource(ctx, req, res, resource);
    return rejectMethod(res, 'GET', 'POST');
  }
  const item = ITEM_PATTERN.exec(pathname);
  if (item) {
    const resource = scopedResource(item[1]);
    if (req.method === 'PATCH') return updateResource(ctx, req, res, resource, item[2]);
    if (req.method === 'DELETE') return Promise.resolve(deleteResource(ctx, req, res, resource, item[2]));
    return rejectMethod(res, 'PATCH', 'DELETE');
  }
  return null;
}
