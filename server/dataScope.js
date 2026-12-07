import { ADMIN_PROFILE_ID, hasPermission } from '../src/permissions.js';
import { HttpError } from './http.js';

const EMPTY_SCOPE = Object.freeze({ towerIds: [], lobIds: [], memberUserIds: [], talentId: '' });

export function effectiveScope(user, moduleId) {
  if (!user || user.profileId === ADMIN_PROFILE_ID) return 'global';
  const scope = user.scopes?.[moduleId];
  return ['global', 'towers', 'team', 'own'].includes(scope) ? scope : 'global';
}

function assignedTalentIds(user) {
  const ids = new Set(user?.scopeAssignments?.memberTalentIds || []);
  if (user?.scopeAssignments?.talentId) ids.add(user.scopeAssignments.talentId);
  return ids;
}

function towerAndLobMatch(db, user, type, id) {
  const { towerIds = [], lobIds = [] } = user.scopeAssignments || EMPTY_SCOPE;
  if (!towerIds.length && !lobIds.length) return false;
  const add = (query, params) => {
    if (db.prepare(query).get(...params)) return true;
    return false;
  };
  if (type === 'opportunity') {
    if (towerIds.length && add(`SELECT 1 FROM opportunities o WHERE o.id = ? AND (o.tower_id IN (${towerIds.map(() => '?').join(',')}) OR EXISTS (SELECT 1 FROM opportunity_towers j WHERE j.opportunity_id = o.id AND j.tower_id IN (${towerIds.map(() => '?').join(',')})))`, [id, ...towerIds, ...towerIds])) return true;
    if (lobIds.length && add(`SELECT 1 FROM opportunities o WHERE o.id = ? AND EXISTS (SELECT 1 FROM opportunity_lobs j WHERE j.opportunity_id = o.id AND j.lob_id IN (${lobIds.map(() => '?').join(',')}))`, [id, ...lobIds])) return true;
    if (lobIds.length && add(`SELECT 1 FROM opportunities o JOIN towers t ON t.id = o.tower_id WHERE o.id = ? AND t.lob_id IN (${lobIds.map(() => '?').join(',')})`, [id, ...lobIds])) return true;
  }
  if (type === 'initiative') {
    if (towerIds.length && add(`SELECT 1 FROM initiatives i WHERE i.id = ? AND (i.tower_id IN (${towerIds.map(() => '?').join(',')}) OR EXISTS (SELECT 1 FROM initiative_towers j WHERE j.initiative_id = i.id AND j.tower_id IN (${towerIds.map(() => '?').join(',')})))`, [id, ...towerIds, ...towerIds])) return true;
    if (lobIds.length && add(`SELECT 1 FROM initiatives i WHERE i.id = ? AND EXISTS (SELECT 1 FROM initiative_lobs j WHERE j.initiative_id = i.id AND j.lob_id IN (${lobIds.map(() => '?').join(',')}))`, [id, ...lobIds])) return true;
    if (lobIds.length && add(`SELECT 1 FROM initiatives i JOIN towers t ON t.id = i.tower_id WHERE i.id = ? AND t.lob_id IN (${lobIds.map(() => '?').join(',')})`, [id, ...lobIds])) return true;
  }
  if (type === 'delivery_project') {
    if (towerIds.length && add(`SELECT 1 FROM delivery_projects WHERE id = ? AND tower_id IN (${towerIds.map(() => '?').join(',')})`, [id, ...towerIds])) return true;
    if (lobIds.length && add(`SELECT 1 FROM delivery_projects p JOIN towers t ON t.id = p.tower_id WHERE p.id = ? AND t.lob_id IN (${lobIds.map(() => '?').join(',')})`, [id, ...lobIds])) return true;
  }
  return false;
}

function talentIdForRecord(db, type, id) {
  const queries = {
    talent: ['SELECT id AS talent_id FROM talents WHERE id = ?', id],
    talent_skill: ['SELECT talent_id FROM talent_skills WHERE id = ?', id],
    assignment: ['SELECT talent_id FROM assignments WHERE id = ?', id],
    performance_review: ['SELECT talent_id FROM performance_reviews WHERE id = ?', id],
    training_plan: ['SELECT talent_id FROM training_plan WHERE id = ?', id],
    talent_certification: ['SELECT talent_id FROM talent_certifications WHERE id = ?', id],
    delivery_project: ['SELECT talent_id FROM delivery_projects WHERE id = ?', id],
  };
  const query = queries[type];
  return query ? (db.prepare(query[0]).get(query[1])?.talent_id || '') : '';
}

/** Enforces the same relationship rules for collections, direct IDs, and mutations. */
export function isRecordInScope(db, user, moduleId, type, id) {
  const scope = effectiveScope(user, moduleId);
  if (scope === 'global') return true;
  if (['activity', 'training_course'].includes(type)) return true;
  if (scope === 'towers') return towerAndLobMatch(db, user, type, id);
  if (scope === 'own' || scope === 'team') {
    const talentId = talentIdForRecord(db, type, id);
    if (!talentId) return false;
    const allowed = assignedTalentIds(user);
    if (scope === 'own') return Boolean(user.scopeAssignments?.talentId && talentId === user.scopeAssignments.talentId);
    if (allowed.has(talentId)) return true;
    const linkedUser = db.prepare('SELECT id FROM users WHERE talent_id = ?').get(talentId)?.id;
    return Boolean(linkedUser && user.scopeAssignments?.memberUserIds?.includes(linkedUser));
  }
  return false;
}

export function isRecordInAnyScope(db, user, moduleIds, type, id, action = 'view') {
  return moduleIds.some((moduleId) => hasPermission(user.permissions, moduleId, action)
    && isRecordInScope(db, user, moduleId, type, id));
}

/** A missing or out-of-scope identifier has the same response, avoiding record-existence leaks. */
export function assertRecordInScope(db, user, moduleId, type, id, notFoundMessage = 'El registro no existe.') {
  if (!isRecordInScope(db, user, moduleId, type, id)) {
    throw new HttpError(404, 'not_found', notFoundMessage);
  }
}

export function assertRecordInAnyScope(db, user, moduleIds, type, id, action = 'view', notFoundMessage = 'El registro no existe.') {
  if (!isRecordInAnyScope(db, user, moduleIds, type, id, action)) throw new HttpError(404, 'not_found', notFoundMessage);
}

export function filterRecordsByScope(db, user, moduleId, type, records, idOf = (record) => record.id) {
  return records.filter((record) => isRecordInScope(db, user, moduleId, type, idOf(record)));
}
