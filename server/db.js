import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AGREEMENT_ID_PREFIX, INITIATIVE_ID_PREFIX, OPPORTUNITY_ID_PREFIX, planIdRename } from './ids.js';
import { normalizeDeliveryTarget, normalizeNaq, parseTalentProfiles } from '../src/people.js';
import { ADMIN_PROFILE_ID, ADMIN_PROFILE_NAME, MEMBER_PROFILE_ID, MEMBER_PROFILE_NAME, fullPermissions, memberPermissions, noPermissions, normalizePermissions, normalizeScopes } from '../src/permissions.js';

const SERVICES_COLUMNS = `id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
      year INTEGER NOT NULL REFERENCES service_years(year),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL`;

// Entity types that may own Workspace links. Widening this list needs a rebuild migration:
// SQLite cannot alter a CHECK constraint in place.
const WORKSPACE_LINK_COLUMNS = `id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('opportunity','initiative','agreement','service','delivery_project')),
      entity_id TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_by_name TEXT NOT NULL DEFAULT ''`;
const WORKSPACE_LINKS_INDEX = 'CREATE INDEX IF NOT EXISTS idx_workspace_links_entity ON workspace_links(entity_type, entity_id, created_at)';

// Shared by the CREATE statement and the rebuild that widens the `kind` CHECK.
const NOTIFICATION_COLUMNS = `id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_name TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK(kind IN ('assignment','mention')),
      entity_type TEXT NOT NULL CHECK(entity_type IN ('opportunity','initiative','agreement','delivery_project')),
      entity_id TEXT NOT NULL, entity_title TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT`;
const NOTIFICATION_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(user_id, read_at, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_entity ON notifications(entity_type, entity_id)',
];

// "Notas y acciones" of opportunities, initiatives, framework agreements, delivery projects and
// performance objectives. `due_date` is the optional ISO date of an action ('' when unset).
// `milestone_id` and `project_milestone_id` keep the two milestone tables separate, so existing
// opportunity links stay untouched. Shared by the CREATE statement and the rebuild that widens the
// entity CHECK (SQLite cannot alter a CHECK constraint in place).
const RECORD_ACTION_COLUMNS = `id TEXT PRIMARY KEY,
       entity_type TEXT NOT NULL CHECK(entity_type IN ('initiative','opportunity','agreement','delivery_project','performance_review')),
       entity_id TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'action' CHECK(kind IN ('note','action')),
       status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','note')),
       user_id TEXT REFERENCES users(id) ON DELETE SET NULL, user_name TEXT NOT NULL,
       created_at TEXT NOT NULL, completed_at TEXT, due_date TEXT NOT NULL DEFAULT '',
       milestone_id TEXT REFERENCES opportunity_milestones(id) ON DELETE SET NULL,
       project_milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL`;
const RECORD_ACTIONS_INDEX = 'CREATE INDEX IF NOT EXISTS idx_record_actions_entity ON record_actions(entity_type, entity_id, created_at)';
const ENTITY_COMMENT_COLUMNS = `id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('opportunity','initiative','agreement','delivery_project')),
      entity_id TEXT NOT NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      user_name TEXT NOT NULL, body TEXT NOT NULL,
      mentions TEXT NOT NULL DEFAULT '[]', edited INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL`;
const ENTITY_COMMENTS_INDEX = 'CREATE INDEX IF NOT EXISTS idx_entity_comments_entity ON entity_comments(entity_type, entity_id, created_at)';

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'member',
     created_at TEXT NOT NULL
   )`,
  // Access profiles ("Usuarios y perfiles"): `permissions` is a JSON object
  // `{ [moduleId]: { view, edit, delete, export } }` (see src/permissions.js).
  `CREATE TABLE IF NOT EXISTS profiles (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL UNIQUE COLLATE NOCASE,
     description TEXT NOT NULL DEFAULT '',
     is_system INTEGER NOT NULL DEFAULT 0,
     permissions TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_activity_at TEXT NOT NULL DEFAULT ''
    )`,
  `CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, sector TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS towers (
       id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
       responsible_id TEXT REFERENCES people(id),
       status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS opportunities (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     account TEXT NOT NULL,
     amount TEXT NOT NULL,
     stage TEXT NOT NULL,
     tower TEXT NOT NULL,
     owner TEXT NOT NULL,
     due TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, delivery_type TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE TABLE IF NOT EXISTS card_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     card_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
     user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
     user_name TEXT NOT NULL,
     action TEXT NOT NULL,
     detail TEXT NOT NULL,
     created_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS initiatives (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'external',
      client_id TEXT REFERENCES clients(id), tower_id TEXT REFERENCES towers(id),
      owner_id TEXT REFERENCES people(id), bid_manager_id TEXT REFERENCES people(id),
      amount TEXT NOT NULL DEFAULT '0', qa_percent REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open', closure_reason TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT 'prospecting',
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL, delivery_type TEXT NOT NULL DEFAULT ''
     )`,
  `CREATE TABLE IF NOT EXISTS framework_agreements (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, client_id TEXT REFERENCES clients(id),
      owner_id TEXT REFERENCES people(id), end_date TEXT NOT NULL DEFAULT '',
       status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
       delivery_type TEXT NOT NULL DEFAULT ''
     )`,
  `CREATE TABLE IF NOT EXISTS opportunity_milestones (
       id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
       title TEXT NOT NULL, due_date TEXT NOT NULL DEFAULT '', completed_at TEXT,
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL
     )`,
  `CREATE TABLE IF NOT EXISTS project_milestones (
       id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES delivery_projects(id) ON DELETE CASCADE,
       title TEXT NOT NULL, due_date TEXT NOT NULL DEFAULT '', completed_at TEXT,
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL
     )`,
  `CREATE TABLE IF NOT EXISTS record_actions (${RECORD_ACTION_COLUMNS})`,
  `CREATE TABLE IF NOT EXISTS record_action_comments (
       id TEXT PRIMARY KEY, action_id TEXT NOT NULL REFERENCES record_actions(id) ON DELETE CASCADE,
       user_id TEXT REFERENCES users(id) ON DELETE SET NULL, user_name TEXT NOT NULL,
       text TEXT NOT NULL, created_at TEXT NOT NULL
     )`,
  `CREATE TABLE IF NOT EXISTS entity_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      user_name TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
    )`,
  'CREATE INDEX IF NOT EXISTS idx_card_events_card ON card_events(card_id, id)',
  // Fiscal years ("ejercicios") that group the service catalog.
  'CREATE TABLE IF NOT EXISTS service_years (year INTEGER PRIMARY KEY, created_at TEXT NOT NULL)',
  // Name uniqueness is per year (idx_services_year_name): the same service may exist in several years.
  `CREATE TABLE IF NOT EXISTS services (${SERVICES_COLUMNS})`,
  `CREATE TABLE IF NOT EXISTS lobs (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS opportunity_towers (
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      tower_id TEXT NOT NULL REFERENCES towers(id), PRIMARY KEY(opportunity_id, tower_id)
    )`,
  `CREATE TABLE IF NOT EXISTS opportunity_lobs (
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      lob_id TEXT NOT NULL REFERENCES lobs(id), PRIMARY KEY(opportunity_id, lob_id)
    )`,
  `CREATE TABLE IF NOT EXISTS opportunity_services (
      opportunity_id TEXT NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
      service_id TEXT NOT NULL REFERENCES services(id), PRIMARY KEY(opportunity_id, service_id)
    )`,
  `CREATE TABLE IF NOT EXISTS initiative_services (
      initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
      service_id TEXT NOT NULL REFERENCES services(id), PRIMARY KEY(initiative_id, service_id)
    )`,
  `CREATE TABLE IF NOT EXISTS initiative_lobs (
      initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
      lob_id TEXT NOT NULL REFERENCES lobs(id), PRIMARY KEY(initiative_id, lob_id)
    )`,
  `CREATE TABLE IF NOT EXISTS initiative_towers (
      initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
      tower_id TEXT NOT NULL REFERENCES towers(id), PRIMARY KEY(initiative_id, tower_id)
    )`,
  `CREATE TABLE IF NOT EXISTS workspace_links (${WORKSPACE_LINK_COLUMNS})`,
  `CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // In-app notifications. Title and message are snapshots taken when the notification is created.
  `CREATE TABLE IF NOT EXISTS notifications (${NOTIFICATION_COLUMNS})`,
  ...NOTIFICATION_INDEXES,
  // "Comentarios" of opportunities, initiatives and framework agreements. `mentions` is a JSON
  // array of the user ids mentioned in `body`; `user_name` is a snapshot of the author's name.
  `CREATE TABLE IF NOT EXISTS entity_comments (${ENTITY_COMMENT_COLUMNS})`,
  ENTITY_COMMENTS_INDEX,
  // Immutable monthly report snapshots ("Informe mensual"): one row per elapsed month 'YYYY-MM',
  // written once by ensureMonthlyReports (server/reports.js) and never updated.
  `CREATE TABLE IF NOT EXISTS monthly_reports (
      period TEXT PRIMARY KEY CHECK(period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
      generated_at TEXT NOT NULL,
      data TEXT NOT NULL
    )`,
  // "People": talents (QA staff), their skills, assignments and training. Seeded once from the
  // private CSVs in content/seed (server/seed.js); afterwards maintained only through the API.
  `CREATE TABLE IF NOT EXISTS talents (
       id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE,
       first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '', second_last_name TEXT NOT NULL DEFAULT '',
       location TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', profile TEXT NOT NULL DEFAULT '',
       level_category TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
  `CREATE TABLE IF NOT EXISTS user_scope_towers (
       user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
       tower_id TEXT NOT NULL REFERENCES towers(id) ON DELETE CASCADE,
       PRIMARY KEY(user_id, tower_id)
     )`,
  `CREATE TABLE IF NOT EXISTS user_scope_lobs (
       user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
       lob_id TEXT NOT NULL REFERENCES lobs(id) ON DELETE CASCADE,
       PRIMARY KEY(user_id, lob_id)
     )`,
  `CREATE TABLE IF NOT EXISTS user_team_members (
       manager_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
       member_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
       PRIMARY KEY(manager_user_id, member_user_id),
       CHECK(manager_user_id <> member_user_id)
     )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_user_team_member_one_team ON user_team_members(member_user_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_talents_name ON talents(name COLLATE NOCASE)',
  // A talent can belong to several LoBs and towers; talents.primary_tower_id marks the main tower.
  `CREATE TABLE IF NOT EXISTS talent_lobs (
      talent_id TEXT NOT NULL REFERENCES talents(id) ON DELETE CASCADE,
      lob_id TEXT NOT NULL REFERENCES lobs(id), PRIMARY KEY(talent_id, lob_id)
    )`,
  'CREATE INDEX IF NOT EXISTS idx_talent_lobs_lob ON talent_lobs(lob_id)',
  `CREATE TABLE IF NOT EXISTS talent_towers (
      talent_id TEXT NOT NULL REFERENCES talents(id) ON DELETE CASCADE,
      tower_id TEXT NOT NULL REFERENCES towers(id), PRIMARY KEY(talent_id, tower_id)
    )`,
  'CREATE INDEX IF NOT EXISTS idx_talent_towers_tower ON talent_towers(tower_id)',
  // Read-only activity catalog: one row per activity, l1..l7 keep the raw cell text (✅, ⚪, text or '').
  `CREATE TABLE IF NOT EXISTS activity_catalog (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
      l1 TEXT NOT NULL DEFAULT '', l2 TEXT NOT NULL DEFAULT '', l3 TEXT NOT NULL DEFAULT '', l4 TEXT NOT NULL DEFAULT '',
      l5 TEXT NOT NULL DEFAULT '', l6 TEXT NOT NULL DEFAULT '', l7 TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS talent_skills (
      id TEXT PRIMARY KEY,
      talent_id TEXT NOT NULL REFERENCES talents(id),
      activity_id TEXT NOT NULL REFERENCES activity_catalog(id),
      current_level INTEGER CHECK(current_level IS NULL OR current_level BETWEEN 1 AND 4),
      target_level INTEGER CHECK(target_level IS NULL OR target_level BETWEEN 1 AND 4),
      certificate TEXT NOT NULL DEFAULT '', comment TEXT NOT NULL DEFAULT '',
      career_level TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  'CREATE INDEX IF NOT EXISTS idx_talent_skills_talent ON talent_skills(talent_id)',
  'CREATE INDEX IF NOT EXISTS idx_talent_skills_activity ON talent_skills(activity_id)',
  `CREATE TABLE IF NOT EXISTS assignments (
      id TEXT PRIMARY KEY,
      talent_id TEXT NOT NULL REFERENCES talents(id),
      tower_id TEXT REFERENCES towers(id), lob_id TEXT REFERENCES lobs(id), client_id TEXT REFERENCES clients(id),
      percentage REAL NOT NULL CHECK(percentage >= 0 AND percentage <= 100),
      completed_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  'CREATE INDEX IF NOT EXISTS idx_assignments_talent ON assignments(talent_id)',
  'CREATE INDEX IF NOT EXISTS idx_assignments_tower ON assignments(tower_id)',
  'CREATE INDEX IF NOT EXISTS idx_assignments_lob ON assignments(lob_id)',
  'CREATE INDEX IF NOT EXISTS idx_assignments_client ON assignments(client_id)',
  `CREATE TABLE IF NOT EXISTS training_catalog (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, family TEXT NOT NULL DEFAULT '',
      istqb_category TEXT NOT NULL DEFAULT '', types TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '',
      level TEXT NOT NULL DEFAULT '', estimated_hours REAL, url TEXT NOT NULL DEFAULT '', validity_months INTEGER,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  // course_id links a catalog course; course_name is the free-text course when it is not in the
  // catalog (and a snapshot of the catalog name otherwise).
  `CREATE TABLE IF NOT EXISTS training_plan (
      id TEXT PRIMARY KEY,
      talent_id TEXT NOT NULL REFERENCES talents(id),
      task TEXT NOT NULL DEFAULT '',
      course_id TEXT REFERENCES training_catalog(id),
      course_name TEXT NOT NULL DEFAULT '', family TEXT NOT NULL DEFAULT '',
      estimated_hours REAL, dedicated_hours REAL, progress REAL,
      status TEXT NOT NULL DEFAULT '',
      start_date TEXT NOT NULL DEFAULT '', planned_end_date TEXT NOT NULL DEFAULT '', actual_end_date TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '', expiry_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  'CREATE INDEX IF NOT EXISTS idx_training_plan_talent ON training_plan(talent_id)',
  'CREATE INDEX IF NOT EXISTS idx_training_plan_course ON training_plan(course_id)',
  // "Certificaciones x talento": catalog certifications a talent holds or is pursuing. status is
  // validated by the API (Obtenida / Pendiente); obtained_date and renewal_date are optional ISO
  // dates and obtained_year the year when only that is known. The expiry derives from the catalog
  // validity, while renewal_date is the date shown in the calendar. completed_date is independent
  // of status: it marks the renewal event as done without adding a new status value.
  `CREATE TABLE IF NOT EXISTS talent_certifications (
      id TEXT PRIMARY KEY,
      talent_id TEXT NOT NULL REFERENCES talents(id),
      course_id TEXT NOT NULL REFERENCES training_catalog(id),
      status TEXT NOT NULL DEFAULT 'Obtenida',
      obtained_date TEXT NOT NULL DEFAULT '', renewal_date TEXT NOT NULL DEFAULT '', obtained_year INTEGER,
      completed_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  'CREATE INDEX IF NOT EXISTS idx_talent_certifications_talent ON talent_certifications(talent_id)',
  'CREATE INDEX IF NOT EXISTS idx_talent_certifications_course ON talent_certifications(course_id)',
  // "Estrategia de formación": one row per year. The list columns hold JSON arrays (business case
  // items, investment lines, category targets, strategic axes and conclusions).
  `CREATE TABLE IF NOT EXISTS training_strategies (
      id TEXT PRIMARY KEY,
      year INTEGER NOT NULL UNIQUE,
      title TEXT NOT NULL DEFAULT '',
      business_case TEXT NOT NULL DEFAULT '[]',
      investment_lines TEXT NOT NULL DEFAULT '[]',
      investment_note TEXT NOT NULL DEFAULT '',
      category_targets TEXT NOT NULL DEFAULT '[]',
      strategic_axes TEXT NOT NULL DEFAULT '[]',
      conclusions TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  // "Performance review": one row per objective of a talent in a year. status is validated by the
  // API (Pendiente / Cumplido / No cumplido); link_url is an optional http(s) link.
  `CREATE TABLE IF NOT EXISTS performance_reviews (
      id TEXT PRIMARY KEY,
      talent_id TEXT NOT NULL REFERENCES talents(id),
      year INTEGER NOT NULL,
      objective TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pendiente',
      link_title TEXT NOT NULL DEFAULT '', link_url TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      result_comment TEXT NOT NULL DEFAULT '', result_date TEXT NOT NULL DEFAULT '',
      next_action_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  'CREATE INDEX IF NOT EXISTS idx_performance_reviews_talent ON performance_reviews(talent_id)',
  'CREATE INDEX IF NOT EXISTS idx_performance_reviews_year ON performance_reviews(year)',
  // "Proyectos": NAQ application portfolio. testing_scope is a JSON array of strings.
  `CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, code TEXT NOT NULL DEFAULT '', application_name TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '', client TEXT NOT NULL DEFAULT '', naq TEXT NOT NULL DEFAULT '',
      project_type TEXT NOT NULL DEFAULT '', delivery_target TEXT NOT NULL DEFAULT '',
      testing_scope TEXT NOT NULL DEFAULT '[]', qa_service_type TEXT NOT NULL DEFAULT '',
      phase TEXT NOT NULL DEFAULT '', risk_level TEXT NOT NULL DEFAULT '', automation TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '', project_url TEXT NOT NULL DEFAULT '', qa_owner TEXT NOT NULL DEFAULT '',
      qa_entry_date TEXT NOT NULL DEFAULT '', target_release_date TEXT NOT NULL DEFAULT '',
      comments TEXT NOT NULL DEFAULT '', created_date TEXT NOT NULL DEFAULT '', attachments TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  // "Proyectos" > "Proyectos": delivery projects. Their links live in workspace_links
  // (entity_type 'delivery_project'); the status values are validated by the API.
  `CREATE TABLE IF NOT EXISTS delivery_projects (
       id TEXT PRIMARY KEY, name TEXT NOT NULL,
       client_id TEXT REFERENCES clients(id), tower_id TEXT REFERENCES towers(id), talent_id TEXT REFERENCES talents(id),
       opportunity_id TEXT REFERENCES opportunities(id) ON DELETE SET NULL,
       sold_amount REAL, actual_cost REAL,
       status TEXT NOT NULL DEFAULT 'Planificado', start_date TEXT NOT NULL DEFAULT '', end_date TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '', delivery_type TEXT NOT NULL DEFAULT '',
      next_action_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )`,
  `CREATE TABLE IF NOT EXISTS project_services (
       project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
       service_id TEXT NOT NULL REFERENCES services(id), PRIMARY KEY(project_id, service_id)
     )`,
  'CREATE INDEX IF NOT EXISTS idx_project_services_service ON project_services(service_id)',
  `CREATE TABLE IF NOT EXISTS delivery_project_services (
       delivery_project_id TEXT NOT NULL REFERENCES delivery_projects(id) ON DELETE CASCADE,
       service_id TEXT NOT NULL REFERENCES services(id), PRIMARY KEY(delivery_project_id, service_id)
     )`,
  'CREATE INDEX IF NOT EXISTS idx_delivery_project_services_service ON delivery_project_services(service_id)',
  'CREATE INDEX IF NOT EXISTS idx_delivery_projects_client ON delivery_projects(client_id)',
  'CREATE INDEX IF NOT EXISTS idx_delivery_projects_tower ON delivery_projects(tower_id)',
  'CREATE INDEX IF NOT EXISTS idx_delivery_projects_talent ON delivery_projects(talent_id)',
];

/** Nullable "Asignado a" column: a system user account, separate from the people-master owner. */
const ASSIGNED_USER_COLUMN = ['assigned_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL'];

export const SERVICE_CATALOG = [
  'QA Automation',
  'API Testing',
  'Performance Testing',
  'Accessibility Testing',
  'AI Testing',
  'QA Consulting',
  'QA Managed Services',
  'Quality Engineering Framework',
  'Otros',
];

const MIGRATION_MARKER = 'legacy_evolution_v1';
const SERVICE_YEARS_MARKER = 'service_years_v1';
const WORKSPACE_LINKS_AGREEMENTS_MARKER = 'workspace_links_agreements_v1';
const SIX_DIGIT_IDS_MARKER = 'six_digit_ids_v1';
const NOTIFICATION_MENTION_KIND_MARKER = 'notification_mention_kind_v1';
const RESOLUTION_DATE_MARKER = 'resolution_date_from_close_v1';
const TALENT_RELATIONS_MARKER = 'talent_relations_backfill_v1';
const TALENT_PROFILES_MARKER = 'talent_profiles_multi_v1';
const TALENT_SORT_ORDER_MARKER = 'talent_sort_order_v1';
const RECORD_ACTIONS_AGREEMENTS_MARKER = 'record_actions_agreements_v1';
const WORKSPACE_LINKS_SERVICES_MARKER = 'workspace_links_services_projects_v1';
const PROJECT_SPANISH_VALUES_MARKER = 'project_spanish_values_v1';
const TALENT_NAMES_MARKER = 'talent_names_split_v1';
const RECORD_ACTION_ENTITIES_MARKER = 'record_actions_projects_reviews_v1';
const ENTITY_COMMENTS_PROJECTS_MARKER = 'entity_comments_projects_v1';
const NOTIFICATION_PROJECTS_MARKER = 'notifications_projects_v1';
const DELIVERY_PROJECT_MILESTONES_MARKER = 'delivery_project_milestones_v1';
const MILESTONE_COMPLETION_MARKER = 'milestone_completion_v1';
const OPPORTUNITY_MILESTONES_BACKFILL_MARKER = 'opportunity_milestones_backfill_v1';

/** Fiscal year that receives the seeded catalog and every service created before years existed. */
export const INITIAL_SERVICE_YEAR = 2026;

/**
 * Runs `fn` inside an immediate write transaction.
 * node:sqlite has no transaction helper, so the statements are explicit.
 */
export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // A failed rollback means the transaction is already gone; the original error matters more.
    }
    throw error;
  }
}

export function applySchema(db) {
  for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
  const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map((row) => row.name);
  if (!sessionColumns.includes('last_activity_at')) db.exec("ALTER TABLE sessions ADD COLUMN last_activity_at TEXT NOT NULL DEFAULT ''");
  // "Usuarios y perfiles": profile, account state and forced password change. `role` stays for compatibility.
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map((row) => row.name);
  if (!userColumns.includes('profile_id')) db.exec('ALTER TABLE users ADD COLUMN profile_id TEXT REFERENCES profiles(id)');
  if (!userColumns.includes('active')) db.exec('ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
  if (!userColumns.includes('limited')) db.exec('ALTER TABLE users ADD COLUMN limited INTEGER NOT NULL DEFAULT 0');
  if (!userColumns.includes('must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  if (!userColumns.includes('last_login_at')) db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT NOT NULL DEFAULT ''");
  if (!userColumns.includes('updated_at')) db.exec("ALTER TABLE users ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
  if (!userColumns.includes('talent_id')) db.exec('ALTER TABLE users ADD COLUMN talent_id TEXT REFERENCES talents(id) ON DELETE SET NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_talent_unique ON users(talent_id) WHERE talent_id IS NOT NULL');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_profile ON users(profile_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)');
  const profileColumns = db.prepare('PRAGMA table_info(profiles)').all().map((row) => row.name);
  if (!profileColumns.includes('scopes')) db.exec("ALTER TABLE profiles ADD COLUMN scopes TEXT NOT NULL DEFAULT '{}'");
  db.exec('CREATE INDEX IF NOT EXISTS idx_user_scope_towers_user ON user_scope_towers(user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_user_scope_lobs_user ON user_scope_lobs(user_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_user_team_members_manager ON user_team_members(manager_user_id)');
  const columns = db.prepare('PRAGMA table_info(opportunities)').all().map((row) => row.name);
  const additions = [
    ['number', "TEXT NOT NULL DEFAULT ''"],
    ['client_id', 'TEXT REFERENCES clients(id)'],
    ['tower_id', 'TEXT REFERENCES towers(id)'],
    ['owner_id', 'TEXT REFERENCES people(id)'],
    ['bid_manager_id', 'TEXT REFERENCES people(id)'],
    ['qa_percent', 'REAL NOT NULL DEFAULT 0'],
    ['closure_reason', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, declaration] of additions) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE opportunities ADD COLUMN ${name} ${declaration}`);
  }
  if (!columns.includes('delivery_type')) db.exec("ALTER TABLE opportunities ADD COLUMN delivery_type TEXT NOT NULL DEFAULT ''");
  const initiativeColumns = db.prepare('PRAGMA table_info(initiatives)').all().map((row) => row.name);
  if (!initiativeColumns.includes('stage')) {
    db.exec("ALTER TABLE initiatives ADD COLUMN stage TEXT NOT NULL DEFAULT 'prospecting'");
  }
  if (!initiativeColumns.includes('delivery_type')) db.exec("ALTER TABLE initiatives ADD COLUMN delivery_type TEXT NOT NULL DEFAULT ''");
  const towerColumns = db.prepare('PRAGMA table_info(towers)').all().map((row) => row.name);
  if (!towerColumns.includes('responsible_id')) {
    db.exec('ALTER TABLE towers ADD COLUMN responsible_id TEXT REFERENCES people(id)');
  }
  if (!towerColumns.includes('lob_id')) {
    db.exec('ALTER TABLE towers ADD COLUMN lob_id TEXT REFERENCES lobs(id)');
  }
  // "Tower principal" of a talent: the tower accountable for its billability. NULL when the
  // talent has no towers; otherwise one of its talent_towers rows (enforced by the API).
  const talentColumns = db.prepare('PRAGMA table_info(talents)').all().map((row) => row.name);
  for (const name of ['first_name', 'last_name', 'second_last_name']) {
    if (!talentColumns.includes(name)) db.exec(`ALTER TABLE talents ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }
  for (const name of ['level_category', 'role']) {
    if (!talentColumns.includes(name)) db.exec(`ALTER TABLE talents ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }
  if (!talentColumns.includes('primary_tower_id')) db.exec('ALTER TABLE talents ADD COLUMN primary_tower_id TEXT REFERENCES towers(id)');
  // Manual display order of "Listado de personas" (drag and drop); backfilled by migrateTalentSortOrder.
  if (!talentColumns.includes('sort_order')) db.exec('ALTER TABLE talents ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
  // Optional ISO dates of an assignment ('' = open); an assignment counts as active between them.
  // completed_date marks a finished assignment independently of its dates and is reversible.
  const assignmentColumns = db.prepare('PRAGMA table_info(assignments)').all().map((row) => row.name);
  for (const name of ['start_date', 'end_date', 'completed_date']) {
    if (!assignmentColumns.includes(name)) db.exec(`ALTER TABLE assignments ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  }
  // The activity catalog became editable, so it tracks its last update like the other resources.
  const activityColumns = db.prepare('PRAGMA table_info(activity_catalog)').all().map((row) => row.name);
  if (!activityColumns.includes('updated_at')) db.exec("ALTER TABLE activity_catalog ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''");
  // Training catalog: "Descripción", "Precio aprox" (euros, NULL when unknown) and "No expira"
  // (1 = the certification never expires; validity_months is then NULL).
  const catalogColumns = db.prepare('PRAGMA table_info(training_catalog)').all().map((row) => row.name);
  for (const [name, declaration] of [['description', "TEXT NOT NULL DEFAULT ''"], ['approx_price', 'REAL'], ['no_expiry', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!catalogColumns.includes(name)) db.exec(`ALTER TABLE training_catalog ADD COLUMN ${name} ${declaration}`);
  }
  // Optional "Fecha de renovación" of a talent certification, used by the calendar, and the
  // independent completion date set from that calendar event ('' = still pending).
  const certificationColumns = db.prepare('PRAGMA table_info(talent_certifications)').all().map((row) => row.name);
  if (!certificationColumns.includes('renewal_date')) db.exec("ALTER TABLE talent_certifications ADD COLUMN renewal_date TEXT NOT NULL DEFAULT ''");
  if (!certificationColumns.includes('completed_date')) db.exec("ALTER TABLE talent_certifications ADD COLUMN completed_date TEXT NOT NULL DEFAULT ''");
  // Performance reviews: optional explanation of a "No cumplido" result and the ISO date on which
  // that result was set. Existing rows keep empty values until the status actually changes.
  const performanceColumns = db.prepare('PRAGMA table_info(performance_reviews)').all().map((row) => row.name);
  for (const [name, declaration] of [['result_comment', "TEXT NOT NULL DEFAULT ''"], ['result_date', "TEXT NOT NULL DEFAULT ''"], ['next_action_date', "TEXT NOT NULL DEFAULT ''"]]) {
    if (!performanceColumns.includes(name)) db.exec(`ALTER TABLE performance_reviews ADD COLUMN ${name} ${declaration}`);
  }
  // NAQ portfolio "Project URL" is a hyperlink: URL plus an optional display text.
  const projectColumns = db.prepare('PRAGMA table_info(projects)').all().map((row) => row.name);
  if (!projectColumns.includes('project_url_text')) db.exec("ALTER TABLE projects ADD COLUMN project_url_text TEXT NOT NULL DEFAULT ''");
  const opportunityAdditions = [
    ['origin', "TEXT NOT NULL DEFAULT ''"],
    ['probability', 'INTEGER'],
    ['expected_close_date', "TEXT NOT NULL DEFAULT ''"],
    ['next_milestone', "TEXT NOT NULL DEFAULT ''"],
    ['next_milestone_date', "TEXT NOT NULL DEFAULT ''"],
    ['need', "TEXT NOT NULL DEFAULT ''"],
    ['initiative_id', 'TEXT REFERENCES initiatives(id)'],
    ['outcome', "TEXT NOT NULL DEFAULT ''"],
    ['pep', "TEXT NOT NULL DEFAULT ''"],
    ['archived_at', 'TEXT'],
    ['archived_by_id', 'TEXT REFERENCES users(id)'],
    ['archived_by_name', "TEXT NOT NULL DEFAULT ''"],
    // Nullable on purpose: legacy rows keep NULL until someone edits them and picks a type.
    ['opportunity_type', 'TEXT'],
    // Optional external reference (client portal, tender or ERP registry number). Not unique.
    ['registry_id', "TEXT NOT NULL DEFAULT ''"],
    ASSIGNED_USER_COLUMN,
    // Optional "Fecha de próxima acción" (ISO date), distinct from the next milestone date.
    ['next_action_date', "TEXT NOT NULL DEFAULT ''"],
    // Optional ISO dates. `resolution_date` replaces `expected_close_date`, which stays in the
    // table (never dropped) but is no longer read or written; see migrateResolutionDate.
    ['delivery_deadline', "TEXT NOT NULL DEFAULT ''"],
    ['resolution_date', "TEXT NOT NULL DEFAULT ''"],
    ['start_date', "TEXT NOT NULL DEFAULT ''"],
    ['end_date', "TEXT NOT NULL DEFAULT ''"],
    // "Scoring calificación IA": NULL or 1-10 with up to two decimals.
    ['ai_score', 'REAL'],
    ['reusable', 'INTEGER NOT NULL DEFAULT 0'],
    ['reusable_reason', "TEXT NOT NULL DEFAULT ''"],
    // Optional ids of the src/data.js enumerations ('' when unset).
    ['market_scope', "TEXT NOT NULL DEFAULT ''"],
    ['contract_type', "TEXT NOT NULL DEFAULT ''"],
    ['service_type', "TEXT NOT NULL DEFAULT ''"],
    // Optional euro values (NULL when unset): "Valor añadido" and its "VA Servicios" part.
    ['added_value', 'REAL'],
    ['services_added_value', 'REAL'],
  ];
  for (const [name, declaration] of opportunityAdditions) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE opportunities ADD COLUMN ${name} ${declaration}`);
  }
  const initiativeAdditions = [
    ['priority', "TEXT NOT NULL DEFAULT 'media'"],
    ['next_action', "TEXT NOT NULL DEFAULT ''"],
    ['next_action_date', "TEXT NOT NULL DEFAULT ''"],
    ['description', "TEXT NOT NULL DEFAULT ''"],
    ['operational_status', "TEXT NOT NULL DEFAULT 'active'"],
    ['archived_at', 'TEXT'],
    ['archived_by_id', 'TEXT REFERENCES users(id)'],
    ['archived_by_name', "TEXT NOT NULL DEFAULT ''"],
    ASSIGNED_USER_COLUMN,
  ];
  for (const [name, declaration] of initiativeAdditions) {
    if (!initiativeColumns.includes(name)) db.exec(`ALTER TABLE initiatives ADD COLUMN ${name} ${declaration}`);
  }
  const agreementColumns = db.prepare('PRAGMA table_info(framework_agreements)').all().map((row) => row.name);
  const agreementAdditions = [
    // 0 is a valid amount for agreements without a committed value.
    ['amount', 'REAL NOT NULL DEFAULT 0'],
    ['notes', "TEXT NOT NULL DEFAULT ''"],
    ['registry_id', "TEXT NOT NULL DEFAULT ''"],
    ASSIGNED_USER_COLUMN,
    // Optional "Fecha próxima acción" (ISO date), like opportunities and initiatives.
    ['next_action_date', "TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [name, declaration] of agreementAdditions) {
    if (!agreementColumns.includes(name)) db.exec(`ALTER TABLE framework_agreements ADD COLUMN ${name} ${declaration}`);
  }
  if (!agreementColumns.includes('delivery_type')) db.exec("ALTER TABLE framework_agreements ADD COLUMN delivery_type TEXT NOT NULL DEFAULT ''");
  const deliveryProjectColumns = db.prepare('PRAGMA table_info(delivery_projects)').all().map((row) => row.name);
  if (!deliveryProjectColumns.includes('delivery_type')) db.exec("ALTER TABLE delivery_projects ADD COLUMN delivery_type TEXT NOT NULL DEFAULT ''");
  for (const [name, declaration] of [
    ['opportunity_id', 'TEXT REFERENCES opportunities(id) ON DELETE SET NULL'],
    ['sold_amount', 'REAL'],
    ['actual_cost', 'REAL'],
  ]) {
    if (!deliveryProjectColumns.includes(name)) db.exec(`ALTER TABLE delivery_projects ADD COLUMN ${name} ${declaration}`);
  }
  // Optional due date of an action; added before runMigrations so the CHECK rebuild copies it.
  const recordActionColumns = db.prepare('PRAGMA table_info(record_actions)').all().map((row) => row.name);
  if (!recordActionColumns.includes('due_date')) db.exec("ALTER TABLE record_actions ADD COLUMN due_date TEXT NOT NULL DEFAULT ''");
  if (!recordActionColumns.includes('milestone_id')) db.exec('ALTER TABLE record_actions ADD COLUMN milestone_id TEXT REFERENCES opportunity_milestones(id) ON DELETE SET NULL');
  if (!recordActionColumns.includes('project_milestone_id')) db.exec('ALTER TABLE record_actions ADD COLUMN project_milestone_id TEXT REFERENCES project_milestones(id) ON DELETE SET NULL');
  db.exec(RECORD_ACTIONS_INDEX);
  db.exec('CREATE INDEX IF NOT EXISTS idx_opportunity_milestones_opportunity ON opportunity_milestones(opportunity_id, due_date, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_project_milestones_project ON project_milestones(project_id, due_date, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_record_action_comments_action ON record_action_comments(action_id, created_at)');
  for (const statement of [
    'CREATE INDEX IF NOT EXISTS idx_opportunity_towers_tower ON opportunity_towers(tower_id)',
    'CREATE INDEX IF NOT EXISTS idx_opportunity_lobs_lob ON opportunity_lobs(lob_id)',
    'CREATE INDEX IF NOT EXISTS idx_opportunity_services_service ON opportunity_services(service_id)',
    'CREATE INDEX IF NOT EXISTS idx_initiative_services_service ON initiative_services(service_id)',
    'CREATE INDEX IF NOT EXISTS idx_initiative_lobs_lob ON initiative_lobs(lob_id)',
    'CREATE INDEX IF NOT EXISTS idx_initiative_towers_tower ON initiative_towers(tower_id)',
    WORKSPACE_LINKS_INDEX,
    'CREATE INDEX IF NOT EXISTS idx_opportunities_initiative ON opportunities(initiative_id)',
    'CREATE INDEX IF NOT EXISTS idx_opportunities_archived ON opportunities(archived_at)',
    'CREATE INDEX IF NOT EXISTS idx_initiatives_archived ON initiatives(archived_at)',
    'CREATE INDEX IF NOT EXISTS idx_towers_lob ON towers(lob_id)',
    'CREATE INDEX IF NOT EXISTS idx_talents_primary_tower ON talents(primary_tower_id)',
    'CREATE INDEX IF NOT EXISTS idx_delivery_projects_opportunity ON delivery_projects(opportunity_id)',
  ]) {
    db.exec(statement);
  }
  runMigrations(db);
}

/**
 * One-time data migration. Guarded by `schema_meta` so repeated boots are no-ops.
 * Preserves IDs and legacy columns; unknown stage values are left untouched.
 */
export function runMigrations(db) {
  // Runs first: the legacy migration below seeds services, which needs the per-year shape.
  migrateServiceYears(db);
  migrateWorkspaceLinkAgreements(db);
  migrateWorkspaceLinkServices(db);
  migrateRecordActionAgreements(db);
  migrateRecordActionEntities(db);
  migrateEntityCommentProjects(db);
  migrateNotificationProjects(db);
  migrateNotificationMentionKind(db);
  migrateDeliveryProjectMilestones(db);
  migrateMilestoneCompletion(db);
  migrateResolutionDate(db);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_services_year_name ON services(year, name COLLATE NOCASE)');
  migrateLegacyEvolution(db);
  // Last: it renames ids that the migrations above may have copied into join tables.
  migrateSixDigitIds(db);
  // Backfill only after opportunity IDs settle; the legacy columns stay available for compatibility.
  migrateOpportunityMilestones(db);
  // After the id renames, so the derived relations reference the final master ids.
  migrateTalentRelations(db);
  migrateTalentProfiles(db);
  migrateTalentSortOrder(db);
  migrateProjectSpanishValues(db);
  migrateTalentNames(db);
  migrateUserProfiles(db);
}

const USER_PROFILES_MARKER = 'user_profiles_v1';

const DEFAULT_PROFILE_DEFINITIONS = [
  {
    id: 'qe-direction', name: 'Dirección QE', description: 'Visión global de QE con edición comercial, de proyectos y personas.',
    grants: { opportunities: ['view', 'edit', 'delete', 'export'], initiatives: ['view', 'edit', 'delete', 'export'], agreements: ['view', 'edit', 'delete', 'export'], projects: ['view', 'edit', 'delete', 'export'], people: ['view', 'edit', 'export'], performance: ['view', 'edit', 'export'], training: ['view', 'edit', 'export'], reports: ['view', 'export'], masterData: ['view', 'edit'] },
  },
  {
    id: 'commercial-manager', name: 'Gestor comercial', description: 'Gestión comercial y de proyectos; Personas solo en lectura.',
    grants: { opportunities: ['view', 'edit', 'delete', 'export'], initiatives: ['view', 'edit', 'delete', 'export'], agreements: ['view', 'edit', 'export'], projects: ['view', 'edit', 'export'], people: ['view'], training: ['view'], reports: ['view', 'export'], masterData: ['view'] },
    scopes: { reports: 'own' },
  },
  {
    id: 'team-lead', name: 'Responsable de equipo', description: 'Acceso acotado a sus towers, LoB y equipo asignados.',
    grants: { opportunities: ['view', 'export'], initiatives: ['view', 'export'], agreements: ['view'], projects: ['view', 'edit', 'export'], people: ['view', 'edit', 'export'], performance: ['view', 'edit'], training: ['view', 'edit', 'export'], reports: ['view', 'export'], masterData: ['view'] },
    scopes: { projects: 'towers', people: 'team', performance: 'team', training: 'team', reports: 'team' },
  },
];

function profilePermissions(grants = {}) {
  const permissions = noPermissions();
  for (const [moduleId, actions] of Object.entries(grants)) {
    for (const action of actions) if (permissions[moduleId] && Object.hasOwn(permissions[moduleId], action)) permissions[moduleId][action] = true;
  }
  return normalizePermissions(permissions);
}

/** Adds completion timestamps and idempotently copies legacy opportunity milestone fields. */
export function migrateMilestoneCompletion(db) {
  const opportunityColumns = db.prepare('PRAGMA table_info(opportunity_milestones)').all().map((row) => row.name);
  if (!opportunityColumns.includes('completed_at')) db.exec('ALTER TABLE opportunity_milestones ADD COLUMN completed_at TEXT');
  const projectColumns = db.prepare('PRAGMA table_info(project_milestones)').all().map((row) => row.name);
  if (!projectColumns.includes('completed_at')) db.exec('ALTER TABLE project_milestones ADD COLUMN completed_at TEXT');
  if (!db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(MILESTONE_COMPLETION_MARKER)) {
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(MILESTONE_COMPLETION_MARKER, new Date().toISOString());
  }
}

/**
 * Copies legacy opportunity milestone fields into the canonical milestone table without deleting
 * the source fields. Exact title/date matches are reused so existing persisted milestones do not
 * become duplicate calendar events.
 */
export function migrateOpportunityMilestones(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(OPPORTUNITY_MILESTONES_BACKFILL_MARKER)) return;
  withTransaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(opportunities)').all().map((row) => row.name);
    if (columns.includes('next_milestone') && columns.includes('next_milestone_date')) {
      const insert = db.prepare(`INSERT INTO opportunity_milestones
        (id, opportunity_id, title, due_date, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM opportunity_milestones WHERE opportunity_id = ? AND title = ? AND due_date = ?)`);
      const now = new Date().toISOString();
      for (const row of db.prepare('SELECT id, next_milestone, next_milestone_date, created_at, updated_at FROM opportunities').all()) {
        const title = row.next_milestone || '';
        const dueDate = row.next_milestone_date || '';
        if (!title && !dueDate) continue;
        insert.run(randomUUID(), row.id, title, dueDate, row.created_at || now, row.updated_at || now, row.id, title, dueDate);
      }
    }
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(OPPORTUNITY_MILESTONES_BACKFILL_MARKER, new Date().toISOString());
  });
}

function parsePermissionsJson(raw) {
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

function defaultProfileScopes(scopes = {}) {
  return normalizeScopes(scopes);
}

/**
 * Seeds the two system profiles and assigns a profile to every user that has none. Runs on every
 * boot and only fills gaps, so it is idempotent and never overrides an administrator's choice:
 * - "Administrador" (all permissions, protected) and "Miembro" (everything except users and
 *   profiles administration, i.e. what members could do before profiles existed).
 * - users without profile: role 'admin' → Administrador, any other role → Miembro.
 * The first time it runs it also guarantees one active Administrador (the oldest account), so a
 * database whose users were all 'member' never ends up without anyone able to manage accounts.
 */
export function migrateUserProfiles(db, now = new Date()) {
  const stamp = now.toISOString();
  withTransaction(db, () => {
    const insert = db.prepare('INSERT OR IGNORE INTO profiles (id, name, description, is_system, permissions, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)');
    insert.run(ADMIN_PROFILE_ID, ADMIN_PROFILE_NAME, 'Acceso completo a todos los módulos y a la administración de usuarios y perfiles.', JSON.stringify(fullPermissions()), stamp, stamp);
    insert.run(MEMBER_PROFILE_ID, MEMBER_PROFILE_NAME, 'Lectura comercial y de proyectos; Personas, desempeño y Formación limitadas a la ficha propia.', JSON.stringify(memberPermissions()), stamp, stamp);
    const storedMember = db.prepare('SELECT permissions FROM profiles WHERE id = ?').get(MEMBER_PROFILE_ID);
    if (storedMember) {
      const legacyMember = fullPermissions();
      for (const action of Object.keys(legacyMember.users)) legacyMember.users[action] = false;
      for (const moduleId of ['opportunities', 'initiatives', 'agreements', 'projects', 'people', 'performance']) {
        legacyMember[moduleId].export = false;
      }
      if (JSON.stringify(normalizePermissions(parsePermissionsJson(storedMember.permissions))) === JSON.stringify(legacyMember)) {
        db.prepare('UPDATE profiles SET permissions = ? WHERE id = ?').run(JSON.stringify(memberPermissions()), MEMBER_PROFILE_ID);
      }
    }
    for (const profile of DEFAULT_PROFILE_DEFINITIONS) {
      db.prepare('INSERT OR IGNORE INTO profiles (id, name, description, is_system, permissions, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)')
        .run(profile.id, profile.name, profile.description, JSON.stringify(profilePermissions(profile.grants)), stamp, stamp);
    }
    const scopesColumn = db.prepare('PRAGMA table_info(profiles)').all().some((row) => row.name === 'scopes');
    if (scopesColumn) {
      const defaults = new Map([
        [ADMIN_PROFILE_ID, defaultProfileScopes()],
        [MEMBER_PROFILE_ID, defaultProfileScopes({ people: 'own', performance: 'own', training: 'own', reports: 'own' })],
        ...DEFAULT_PROFILE_DEFINITIONS.map((profile) => [profile.id, defaultProfileScopes(profile.scopes)]),
      ]);
      const updateScopes = db.prepare("UPDATE profiles SET scopes = ? WHERE id = ? AND (scopes = '{}' OR scopes IS NULL)");
      for (const [id, scopes] of defaults) updateScopes.run(JSON.stringify(scopes), id);
    }
    db.prepare("UPDATE users SET profile_id = ? WHERE profile_id IS NULL AND role = 'admin'").run(ADMIN_PROFILE_ID);
    db.prepare('UPDATE users SET profile_id = ? WHERE profile_id IS NULL').run(MEMBER_PROFILE_ID);
    if (!db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(USER_PROFILES_MARKER)) {
      const admins = Number(db.prepare('SELECT COUNT(*) AS count FROM users WHERE profile_id = ? AND active = 1').get(ADMIN_PROFILE_ID).count);
      if (admins === 0) {
        const oldest = db.prepare('SELECT id FROM users WHERE active = 1 ORDER BY created_at, rowid LIMIT 1').get();
        if (oldest) db.prepare("UPDATE users SET profile_id = ?, role = 'admin' WHERE id = ?").run(ADMIN_PROFILE_ID, oldest.id);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(USER_PROFILES_MARKER, stamp);
    }
  });
}

/** Backfills new name components without changing the existing full name used by legacy records. */
export function migrateTalentNames(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(TALENT_NAMES_MARKER)) return;
  withTransaction(db, () => {
    const update = db.prepare('UPDATE talents SET first_name = ?, last_name = ?, second_last_name = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, name FROM talents').all()) {
      const parts = String(row.name ?? '').split(',').map((part) => part.trim()).filter(Boolean);
      const [lastName, secondLastName, firstName] = parts.length > 1
        ? [parts[0], parts.length > 2 ? parts[1] : '', parts.at(-1)]
        : ['', '', String(row.name ?? '')];
      update.run(firstName, lastName, secondLastName, row.id);
    }
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(TALENT_NAMES_MARKER, new Date().toISOString());
  });
}

function migrateLegacyEvolution(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(MIGRATION_MARKER)) return;
  withTransaction(db, () => {
    const now = new Date().toISOString();
    db.prepare('INSERT OR IGNORE INTO service_years (year, created_at) VALUES (?, ?)').run(INITIAL_SERVICE_YEAR, now);
    const seedService = db.prepare(
      'INSERT OR IGNORE INTO services (id, name, description, status, year, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    SERVICE_CATALOG.forEach((name, index) => {
      seedService.run(`SVC-${String(index + 1).padStart(4, '0')}`, name, '', 'active', INITIAL_SERVICE_YEAR, now, now);
    });

    db.exec(`
      UPDATE opportunities SET
        outcome = CASE stage WHEN 'won' THEN 'won' WHEN 'lost' THEN 'lost' ELSE outcome END,
        stage = CASE stage
          WHEN 'prospecting' THEN 'prospecting'
          WHEN 'analysis' THEN 'identified'
          WHEN 'waiting' THEN 'negotiation'
          WHEN 'proposal' THEN 'proposal'
          WHEN 'won' THEN 'result'
          WHEN 'lost' THEN 'result'
          ELSE stage END
      WHERE stage IN ('prospecting','analysis','waiting','proposal','won','lost')
    `);

    db.exec(`
      UPDATE initiatives SET
        operational_status = CASE WHEN stage = 'lost' THEN 'discarded' ELSE operational_status END,
        stage = CASE stage
          WHEN 'prospecting' THEN 'pending'
          WHEN 'analysis' THEN 'in_progress'
          WHEN 'waiting' THEN 'following'
          WHEN 'proposal' THEN 'following'
          WHEN 'won' THEN 'completed'
          WHEN 'lost' THEN 'pending'
          ELSE stage END
      WHERE stage IN ('prospecting','analysis','waiting','proposal','won','lost')
    `);

    db.exec(`
      INSERT OR IGNORE INTO opportunity_towers (opportunity_id, tower_id)
      SELECT id, tower_id FROM opportunities WHERE tower_id IS NOT NULL AND tower_id <> ''
    `);

    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(MIGRATION_MARKER, now);
  });
}

/**
 * Moves services to fiscal years. Guarded by `schema_meta`, so it runs once per database.
 * Creates year 2026 and, when `services` still has the pre-year shape (global UNIQUE name, no
 * `year`), rebuilds the table inside one transaction: same ids and column values, every existing
 * service assigned to 2026, and name uniqueness moved to the per-year index. Join tables
 * reference services by id, so their rows stay valid; the foreign key check proves it.
 */
export function migrateServiceYears(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(SERVICE_YEARS_MARKER)) return;
  const hasYear = db.prepare('PRAGMA table_info(services)').all().some((row) => row.name === 'year');
  // SQLite ignores this pragma inside a transaction, so it is switched around the rebuild.
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (!hasYear) db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      const now = new Date().toISOString();
      db.prepare('INSERT OR IGNORE INTO service_years (year, created_at) VALUES (?, ?)').run(INITIAL_SERVICE_YEAR, now);
      if (!hasYear) {
        db.exec(`CREATE TABLE services_next (${SERVICES_COLUMNS})`);
        db.prepare(
          `INSERT INTO services_next (id, name, description, status, year, created_at, updated_at)
           SELECT id, name, description, status, ?, created_at, updated_at FROM services`,
        ).run(INITIAL_SERVICE_YEAR);
        db.exec('DROP TABLE services');
        db.exec('ALTER TABLE services_next RENAME TO services');
        // Only the tables touched by the rebuild: unrelated legacy rows must not block it.
        const broken = ['services', 'opportunity_services', 'initiative_services']
          .flatMap((table) => db.prepare(`PRAGMA foreign_key_check(${table})`).all());
        if (broken.length > 0) throw new Error(`Service year migration left ${broken.length} broken foreign key reference(s).`);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(SERVICE_YEARS_MARKER, now);
    });
  } finally {
    if (!hasYear && foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * Lets framework agreements own Workspace links. Guarded by `schema_meta`, so it runs once per
 * database. When `workspace_links` still has the CHECK that only allows opportunities and
 * initiatives, the table is rebuilt inside one transaction with the widened CHECK: same ids and
 * column values, and its index is recreated. A fresh database already has the new CHECK, so
 * only the marker is written.
 */
export function migrateWorkspaceLinkAgreements(db) {
  rebuildWorkspaceLinksOnce(db, WORKSPACE_LINKS_AGREEMENTS_MARKER, "'agreement'");
}

/**
 * Lets services (Datos Maestros) and delivery projects own Workspace links. Same guarded rebuild
 * as migrateWorkspaceLinkAgreements: ids, rowids and values are preserved; a database that already
 * has the widened CHECK only gets the marker.
 */
export function migrateWorkspaceLinkServices(db) {
  rebuildWorkspaceLinksOnce(db, WORKSPACE_LINKS_SERVICES_MARKER, "'delivery_project'");
}

/** Rebuilds `workspace_links` with the current CHECK unless its SQL already contains `requiredToken`. */
function rebuildWorkspaceLinksOnce(db, marker, requiredToken) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(marker)) return;
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workspace_links'").get()?.sql ?? '';
  const needsRebuild = !tableSql.includes(requiredToken);
  // SQLite ignores this pragma inside a transaction, so it is switched around the rebuild.
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (needsRebuild) db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      if (needsRebuild) {
        db.exec(`CREATE TABLE workspace_links_next (${WORKSPACE_LINK_COLUMNS})`);
        db.exec(`INSERT INTO workspace_links_next (rowid, id, entity_type, entity_id, title, url, created_at, created_by_id, created_by_name)
           SELECT rowid, id, entity_type, entity_id, title, url, created_at, created_by_id, created_by_name FROM workspace_links`);
        db.exec('DROP TABLE workspace_links');
        db.exec('ALTER TABLE workspace_links_next RENAME TO workspace_links');
        db.exec(WORKSPACE_LINKS_INDEX);
        const broken = db.prepare('PRAGMA foreign_key_check(workspace_links)').all();
        if (broken.length > 0) throw new Error(`Workspace link migration left ${broken.length} broken foreign key reference(s).`);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(marker, new Date().toISOString());
    });
  } finally {
    if (needsRebuild && foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * Lets framework agreements own record actions ("Notas y acciones"). Guarded by `schema_meta`, so
 * it runs once per database. When `record_actions` still has the CHECK that only allows
 * opportunities and initiatives, the table is rebuilt inside one transaction with the widened
 * CHECK: same rowids, ids and column values (including `due_date`, added by applySchema first),
 * and its index is recreated. `record_action_comments` keeps referencing `record_actions` by name,
 * so its foreign key stays valid; the foreign key check proves it. A fresh database already has
 * the new CHECK, so only the marker is written.
 */
export function migrateRecordActionAgreements(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(RECORD_ACTIONS_AGREEMENTS_MARKER)) return;
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'record_actions'").get()?.sql ?? '';
  const needsRebuild = !tableSql.includes("'agreement'");
  // SQLite ignores this pragma inside a transaction, so it is switched around the rebuild.
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (needsRebuild) db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      if (needsRebuild) {
        const columns = 'id, entity_type, entity_id, text, kind, status, user_id, user_name, created_at, completed_at, due_date, milestone_id';
        db.exec(`CREATE TABLE record_actions_next (${RECORD_ACTION_COLUMNS})`);
        db.exec(`INSERT INTO record_actions_next (rowid, ${columns}) SELECT rowid, ${columns} FROM record_actions`);
        db.exec('DROP TABLE record_actions');
        db.exec('ALTER TABLE record_actions_next RENAME TO record_actions');
        db.exec(RECORD_ACTIONS_INDEX);
        const broken = ['record_actions', 'record_action_comments'].flatMap((table) => db.prepare(`PRAGMA foreign_key_check(${table})`).all());
        if (broken.length > 0) throw new Error(`Record action migration left ${broken.length} broken foreign key reference(s).`);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(RECORD_ACTIONS_AGREEMENTS_MARKER, new Date().toISOString());
    });
  } finally {
    if (needsRebuild && foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

/** Rebuilds a polymorphic table inside a transaction so a widened CHECK reaches existing databases. */
function rebuildTableForEntityTypes(db, { marker, table, definition, requiredTokens, indexes, label }) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(marker)) return;
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)?.sql ?? '';
  const needsRebuild = requiredTokens.some((token) => !tableSql.includes(token));
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (needsRebuild) db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      if (needsRebuild) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name).join(', ');
        db.exec(`CREATE TABLE ${table}_next (${definition})`);
        db.exec(`INSERT INTO ${table}_next (rowid, ${columns}) SELECT rowid, ${columns} FROM ${table}`);
        db.exec(`DROP TABLE ${table}`);
        db.exec(`ALTER TABLE ${table}_next RENAME TO ${table}`);
        for (const statement of indexes) db.exec(statement);
        const broken = [table, 'record_action_comments'].flatMap((name) => db.prepare(`PRAGMA foreign_key_check(${name})`).all());
        if (broken.length > 0) throw new Error(`${label} migration left ${broken.length} broken foreign key reference(s).`);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(marker, new Date().toISOString());
    });
  } finally {
    if (needsRebuild && foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

/** Lets delivery projects and performance objectives own "Notas y acciones". */
export function migrateRecordActionEntities(db) {
  rebuildTableForEntityTypes(db, {
    marker: RECORD_ACTION_ENTITIES_MARKER,
    table: 'record_actions',
    definition: RECORD_ACTION_COLUMNS,
    requiredTokens: ["'delivery_project'", "'performance_review'"],
    indexes: [RECORD_ACTIONS_INDEX],
    label: 'Record action entity',
  });
}

/** Lets delivery projects own "Comentarios" and notify their mentions. */
export function migrateEntityCommentProjects(db) {
  rebuildTableForEntityTypes(db, {
    marker: ENTITY_COMMENTS_PROJECTS_MARKER,
    table: 'entity_comments',
    definition: ENTITY_COMMENT_COLUMNS,
    requiredTokens: ["'delivery_project'"],
    indexes: [ENTITY_COMMENTS_INDEX],
    label: 'Entity comment',
  });
}

/** Lets mention notifications point at a delivery project. */
export function migrateNotificationProjects(db) {
  rebuildTableForEntityTypes(db, {
    marker: NOTIFICATION_PROJECTS_MARKER,
    table: 'notifications',
    definition: NOTIFICATION_COLUMNS,
    requiredTokens: ["'delivery_project'"],
    indexes: NOTIFICATION_INDEXES,
    label: 'Notification entity',
  });
}

/**
 * Moves a delivery project's former manual "Próximo hito" into `project_milestones` once, then
 * drops the two legacy columns. Fresh databases already have the new shape and only get a marker.
 */
export function migrateDeliveryProjectMilestones(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(DELIVERY_PROJECT_MILESTONES_MARKER)) return;
  withTransaction(db, () => {
    const columns = db.prepare('PRAGMA table_info(delivery_projects)').all().map((row) => row.name);
    if (columns.includes('next_milestone') && columns.includes('next_milestone_date')) {
      const now = new Date().toISOString();
      const insert = db.prepare('INSERT INTO project_milestones (id, project_id, title, due_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const row of db.prepare('SELECT id, next_milestone, next_milestone_date FROM delivery_projects').all()) {
        if (!row.next_milestone && !row.next_milestone_date) continue;
        insert.run(randomUUID(), row.id, row.next_milestone || '', row.next_milestone_date || '', now, now);
      }
      db.exec('ALTER TABLE delivery_projects DROP COLUMN next_milestone');
      db.exec('ALTER TABLE delivery_projects DROP COLUMN next_milestone_date');
    }
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(DELIVERY_PROJECT_MILESTONES_MARKER, new Date().toISOString());
  });
}

/**
 * Copies the retired "Fecha estimada de cierre" (`expected_close_date`) into "Fecha resolución"
 * (`resolution_date`) for rows whose resolution date is still empty. Guarded by `schema_meta`,
 * so it runs once per database; it never overwrites a resolution date and keeps the old column.
 */
export function migrateResolutionDate(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(RESOLUTION_DATE_MARKER)) return;
  withTransaction(db, () => {
    db.exec(`UPDATE opportunities SET resolution_date = expected_close_date
              WHERE (resolution_date IS NULL OR resolution_date = '')
                AND expected_close_date IS NOT NULL AND expected_close_date <> ''`);
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(RESOLUTION_DATE_MARKER, new Date().toISOString());
  });
}

/**
 * Backfills the talent relations added with "People" multi-LoB/tower support from the existing
 * assignments: every tower and LoB a talent was assigned to becomes a relation, and the tower with
 * the highest summed assignment percentage becomes its primary tower. Guarded by `schema_meta`, so
 * it runs once per database; talents that already have a primary tower keep it, and later edits are
 * never overwritten. Rows that point at missing masters are skipped instead of breaking boot.
 */
export function migrateTalentRelations(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(TALENT_RELATIONS_MARKER)) return;
  withTransaction(db, () => {
    db.exec(`
      INSERT OR IGNORE INTO talent_towers (talent_id, tower_id)
      SELECT DISTINCT assignments.talent_id, assignments.tower_id
        FROM assignments
       WHERE assignments.tower_id IS NOT NULL AND assignments.tower_id <> ''
         AND EXISTS (SELECT 1 FROM towers WHERE towers.id = assignments.tower_id)
    `);
    db.exec(`
      INSERT OR IGNORE INTO talent_lobs (talent_id, lob_id)
      SELECT DISTINCT assignments.talent_id, assignments.lob_id
        FROM assignments
       WHERE assignments.lob_id IS NOT NULL AND assignments.lob_id <> ''
         AND EXISTS (SELECT 1 FROM lobs WHERE lobs.id = assignments.lob_id)
    `);
    // Deterministic tie-break on the tower id, so two equal towers always resolve the same way.
    db.exec(`
      UPDATE talents SET primary_tower_id = (
        SELECT assignments.tower_id
          FROM assignments
         WHERE assignments.talent_id = talents.id
           AND assignments.tower_id IS NOT NULL AND assignments.tower_id <> ''
           AND EXISTS (SELECT 1 FROM towers WHERE towers.id = assignments.tower_id)
         GROUP BY assignments.tower_id
         ORDER BY SUM(assignments.percentage) DESC, assignments.tower_id ASC
         LIMIT 1
      )
      WHERE primary_tower_id IS NULL
    `);
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(TALENT_RELATIONS_MARKER, new Date().toISOString());
  });
}

/**
 * "Perfil" became a multi-select stored as a JSON array in `talents.profile`. Converts the former
 * single values once: 'Ambos' → ["Funcional","No funcional"], a known profile → [profile], empty →
 * [], anything unknown → []. Guarded by `schema_meta`; later boots leave user edits alone.
 */
export function migrateTalentProfiles(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(TALENT_PROFILES_MARKER)) return;
  withTransaction(db, () => {
    const update = db.prepare('UPDATE talents SET profile = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, profile FROM talents').all()) {
      const next = JSON.stringify(parseTalentProfiles(row.profile));
      if (next !== row.profile) update.run(next, row.id);
    }
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(TALENT_PROFILES_MARKER, new Date().toISOString());
  });
}

/**
 * Backfills the manual order of "Listado de personas" once, following the former alphabetical
 * list (1..n). Guarded by `schema_meta`, so later reorders are never overwritten.
 */
export function migrateTalentSortOrder(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(TALENT_SORT_ORDER_MARKER)) return;
  withTransaction(db, () => {
    const update = db.prepare('UPDATE talents SET sort_order = ? WHERE id = ?');
    db.prepare('SELECT id FROM talents ORDER BY name COLLATE NOCASE, id').all().forEach((row, index) => update.run(index + 1, row.id));
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(TALENT_SORT_ORDER_MARKER, new Date().toISOString());
  });
}

/**
 * Translates the legacy English NAQ (Low/Medium/High → Bajo/Medio/Alto) and Delivery target
 * (Traditional/Integrated/Continuous → Tradicional/Integrado/Continuo) values of the NAQ portfolio.
 * Unknown values are kept as they are. Guarded by `schema_meta`, so it runs once per database.
 */
export function migrateProjectSpanishValues(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(PROJECT_SPANISH_VALUES_MARKER)) return;
  withTransaction(db, () => {
    const update = db.prepare('UPDATE projects SET naq = ?, delivery_target = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, naq, delivery_target FROM projects').all()) {
      const naq = normalizeNaq(row.naq);
      const deliveryTarget = normalizeDeliveryTarget(row.delivery_target);
      if (naq !== row.naq || deliveryTarget !== row.delivery_target) update.run(naq, deliveryTarget, row.id);
    }
    db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(PROJECT_SPANISH_VALUES_MARKER, new Date().toISOString());
  });
}

/**
 * Lets notifications have the 'mention' kind. Guarded by `schema_meta`, so it runs once per
 * database. When `notifications` still has the CHECK that only allows 'assignment', the table is
 * rebuilt inside one transaction with the widened CHECK: same rowids, ids and column values (the
 * list order relies on rowid), and its indexes are recreated. A fresh database already has the
 * new CHECK, so only the marker is written.
 */
export function migrateNotificationMentionKind(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(NOTIFICATION_MENTION_KIND_MARKER)) return;
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'").get()?.sql ?? '';
  const needsRebuild = !tableSql.includes("'mention'");
  // SQLite ignores this pragma inside a transaction, so it is switched around the rebuild.
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (needsRebuild) db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      if (needsRebuild) {
        const columns = 'id, user_id, actor_user_id, actor_name, kind, entity_type, entity_id, entity_title, message, created_at, read_at';
        db.exec(`CREATE TABLE notifications_next (${NOTIFICATION_COLUMNS})`);
        db.exec(`INSERT INTO notifications_next (rowid, ${columns}) SELECT rowid, ${columns} FROM notifications`);
        db.exec('DROP TABLE notifications');
        db.exec('ALTER TABLE notifications_next RENAME TO notifications');
        for (const statement of NOTIFICATION_INDEXES) db.exec(statement);
        const broken = db.prepare('PRAGMA foreign_key_check(notifications)').all();
        if (broken.length > 0) throw new Error(`Notification kind migration left ${broken.length} broken foreign key reference(s).`);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(NOTIFICATION_MENTION_KIND_MARKER, new Date().toISOString());
    });
  } finally {
    if (needsRebuild && foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * Commercial entities renamed by `migrateSixDigitIds`: their table, id prefix, the entity_type
 * strings that reference them in polymorphic tables (plural aliases cover any older writer), the
 * foreign key columns that hold their ids, and the event detail JSON keys that carry their ids.
 */
const COMMERCIAL_ID_RENAMES = [
  {
    table: 'opportunities',
    prefix: OPPORTUNITY_ID_PREFIX,
    entityTypes: ['opportunity', 'opportunities'],
     references: [['card_events', 'card_id'], ['opportunity_towers', 'opportunity_id'], ['opportunity_lobs', 'opportunity_id'], ['opportunity_services', 'opportunity_id'], ['opportunity_milestones', 'opportunity_id']],
    detailKeys: ['opportunityId', 'cardId'],
  },
  {
    table: 'initiatives',
    prefix: INITIATIVE_ID_PREFIX,
    entityTypes: ['initiative', 'initiatives'],
    references: [
      ['opportunities', 'initiative_id'],
      ['initiative_services', 'initiative_id'],
      ['initiative_lobs', 'initiative_id'],
      ['initiative_towers', 'initiative_id'],
    ],
    detailKeys: ['initiativeId', 'fromInitiativeId'],
  },
  {
    table: 'framework_agreements',
    prefix: AGREEMENT_ID_PREFIX,
    entityTypes: ['agreement', 'agreements', 'framework_agreements'],
    references: [],
    detailKeys: ['agreementId'],
  },
];
const POLYMORPHIC_ID_TABLES = ['record_actions', 'workspace_links', 'entity_events', 'notifications', 'entity_comments'];
const EVENT_DETAIL_TABLES = ['entity_events', 'card_events'];

/**
 * Renames opportunity, initiative and framework agreement ids to `OP-`/`IN-`/`AM-` plus six
 * digits (numbering rules in `planIdRename`). Guarded by `schema_meta`, so it runs once per
 * database. Runs in one transaction with foreign keys off (no ON UPDATE CASCADE exists), rewrites
 * every foreign key column, polymorphic (entity_type, entity_id) pair and event detail JSON id,
 * and rolls back unless the foreign key check over the touched tables is clean.
 */
export function migrateSixDigitIds(db) {
  if (db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(SIX_DIGIT_IDS_MARKER)) return;
  const plans = COMMERCIAL_ID_RENAMES.map((entity) => ({
    ...entity,
    rename: planIdRename(db.prepare(`SELECT id, created_at FROM ${entity.table}`).all(), entity.prefix),
  }));
  const needsRename = plans.some((plan) => plan.rename.size > 0);
  // SQLite ignores this pragma inside a transaction, so it is switched around the rename.
  const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys);
  if (needsRename) db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(db, () => {
      if (needsRename) {
        for (const plan of plans) renameEntityIds(db, plan);
        rewriteEventDetailIds(db, plans);
        const touched = new Set(plans.flatMap((plan) => [plan.table, ...plan.references.map(([table]) => table)]));
        const broken = [...touched].flatMap((table) => db.prepare(`PRAGMA foreign_key_check(${table})`).all());
        if (broken.length > 0) throw new Error(`Six-digit id migration left ${broken.length} broken foreign key reference(s).`);
      }
      db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)').run(SIX_DIGIT_IDS_MARKER, new Date().toISOString());
    });
  } finally {
    if (needsRename && foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

function renameEntityIds(db, { table, entityTypes, references, rename }) {
  if (rename.size === 0) return;
  const statements = [
    db.prepare(`UPDATE ${table} SET id = $next WHERE id = $old`),
    ...references.map(([refTable, column]) => db.prepare(`UPDATE ${refTable} SET ${column} = $next WHERE ${column} = $old`)),
    ...POLYMORPHIC_ID_TABLES.flatMap((refTable) =>
      entityTypes.map((type) => db.prepare(`UPDATE ${refTable} SET entity_id = $next WHERE entity_type = '${type}' AND entity_id = $old`))),
    // Notification messages embed the id ("... la Oportunidad OP-1: Título"); keep the snapshot consistent.
    ...entityTypes.map((type) => db.prepare(
      `UPDATE notifications SET message = replace(message, ' ' || $old || ':', ' ' || $next || ':') WHERE entity_type = '${type}' AND entity_id = $next`,
    )),
  ];
  for (const [old, next] of rename) {
    for (const statement of statements) statement.run({ old, next });
  }
}

/** Rewrites exact id values stored under the known detail keys; other JSON is left byte-identical. */
function rewriteEventDetailIds(db, plans) {
  const renameByKey = new Map();
  for (const plan of plans) for (const key of plan.detailKeys) renameByKey.set(key, plan.rename);
  const rewrite = (value) => {
    if (Array.isArray(value)) {
      let changed = false;
      const items = value.map((item) => {
        const result = rewrite(item);
        changed ||= result.changed;
        return result.value;
      });
      return { value: changed ? items : value, changed };
    }
    if (value === null || typeof value !== 'object') return { value, changed: false };
    let changed = false;
    const next = {};
    for (const [key, item] of Object.entries(value)) {
      const rename = renameByKey.get(key);
      if (rename && typeof item === 'string' && rename.has(item)) {
        next[key] = rename.get(item);
        changed = true;
      } else {
        const result = rewrite(item);
        next[key] = result.value;
        changed ||= result.changed;
      }
    }
    return { value: changed ? next : value, changed };
  };
  for (const table of EVENT_DETAIL_TABLES) {
    const update = db.prepare(`UPDATE ${table} SET detail = ? WHERE id = ?`);
    for (const row of db.prepare(`SELECT id, detail FROM ${table}`).all()) {
      let parsed;
      try {
        parsed = JSON.parse(row.detail);
      } catch {
        continue;
      }
      const result = rewrite(parsed);
      if (result.changed) update.run(JSON.stringify(result.value), row.id);
    }
  }
}

/**
 * Opens (creating when needed) the SQLite database and makes it ready for use.
 * Safe to call repeatedly: every statement is idempotent.
 */
export function openDatabase(dbPath) {
  if (!dbPath || typeof dbPath !== 'string') {
    throw new Error('openDatabase requires a database path');
  }

  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    applySchema(db);
  } catch (error) {
    // A failed migration must not leak the handle: the file stays locked on Windows otherwise.
    closeDatabase(db);
    throw error;
  }
  return db;
}

/**
 * Kept as a backwards-compatible no-op. Application startup must never create demo business data.
 */
export function seedDatabase() {
  return 0;
}

export function closeDatabase(db) {
  if (!db) return;
  try {
    db.close();
  } catch {
    // Closing an already closed database is not an error worth escalating.
  }
}
