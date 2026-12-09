import { useEffect, useState } from 'react';
import { useNotice } from './NoticeContext.jsx';
import {
  createAction, createActionComment, createMilestone, deleteAction, deleteMilestone, listActions, listMilestones,
  updateAction, updateMilestone,
} from './api.js';
import { MILESTONE_ENTITY_PATHS, isScheduledPendingAction } from './recordActions.js';
import { getActionEditPayload, getMilestoneEditPayload, updateIfChanged } from './recordEdits.js';
import { toLocalIsoDate } from './calendar.js';
import { useModuleAccess } from './PermissionsContext.jsx';
import { moduleForRecordType } from './permissions.js';

/** Notes, actions, and milestones (opportunities and delivery projects) for one persisted CRM record. */
export default function RecordActions({ type, id, onNextActionDateChange, onScheduledChange, onMilestonesChange, onMutation, onMilestoneMutation, onNotice }) {
  const globalNotice = useNotice();
  const notice = onNotice || globalNotice;
  const [items, setItems] = useState([]);
  const [milestones, setMilestones] = useState([]);
  const [kind, setKind] = useState('action');
  const [text, setText] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [milestoneId, setMilestoneId] = useState('');
  const [editing, setEditing] = useState(null);
  const [newMilestone, setNewMilestone] = useState({ title: '', dueDate: '' });
  const [editingMilestone, setEditingMilestone] = useState(null);
  const [commentTexts, setCommentTexts] = useState({});
  const [error, setError] = useState('');
  const [actionTextError, setActionTextError] = useState('');
  const [milestoneTitleError, setMilestoneTitleError] = useState('');
  const [editTextError, setEditTextError] = useState('');
  const [editMilestoneTitleError, setEditMilestoneTitleError] = useState('');
  const today = toLocalIsoDate(new Date());
  const supportsMilestones = Boolean(MILESTONE_ENTITY_PATHS[type]);
  // Notes, actions and milestones are part of the record: changing them needs "Crear/Editar";
  // commenting an action only needs "Ver".
  const { canEdit } = useModuleAccess(moduleForRecordType(type));

  // Milestones are announced only after a successful load, so legacy saved values stay visible
  // until the real list is known.
  const publishMilestones = (list) => onMilestonesChange?.(list);
  const refresh = async () => {
    try {
      const [{ actions }, milestoneResult] = await Promise.all([
        listActions(type, id),
        supportsMilestones ? listMilestones(type, id) : Promise.resolve({ milestones: [] }),
      ]);
      const loadedMilestones = milestoneResult.milestones || [];
      setItems(actions || []);
      setMilestones(loadedMilestones);
      publishMilestones(loadedMilestones);
      setError('');
    } catch (err) {
      setError(err?.message || 'No se pudieron cargar las notas y acciones.');
    }
  };

  useEffect(() => { void refresh(); }, [type, id]);
  useEffect(() => { onScheduledChange?.(items.some(isScheduledPendingAction)); }, [items]);

  const finishMutation = (payload) => {
    if (typeof payload?.nextActionDate === 'string') onNextActionDateChange?.(payload.nextActionDate);
    onMutation?.();
    setError('');
  };

  const add = async () => {
    if (!text.trim()) { setActionTextError('Este campo es obligatorio'); return; }
    try {
      const payload = await createAction(type, id, { text: text.trim(), kind, ...(kind === 'action' ? { dueDate, ...(supportsMilestones ? { milestoneId } : {}) } : {}) });
      setItems((current) => [payload.action, ...current]);
      setText('');
      setActionTextError('');
      setDueDate('');
      setMilestoneId('');
      finishMutation(payload);
      notice(kind === 'note' ? 'Nota guardada.' : 'Acción guardada.');
    } catch (err) { setError(err?.message || 'No se pudo guardar.'); notice(err?.message || 'No se pudo guardar.', 'error'); }
  };

  const saveEdit = async () => {
    if (!editing) return;
    if (!editing.text.trim()) { setEditTextError('Este campo es obligatorio'); return; }
    const current = items.find((item) => item.id === editing.id);
    try {
      const result = await updateIfChanged(
        current,
        editing,
        (original, submitted) => getActionEditPayload(original, submitted, supportsMilestones),
        (update) => updateAction(editing.id, update),
      );
      if (!result.changed) {
        setEditing(null);
        setEditTextError('');
        setError('');
        return;
      }
      const payload = result.result;
      setItems((current) => current.map((item) => item.id === editing.id ? payload.action : item));
      setEditing(null);
      setEditTextError('');
      finishMutation(payload);
      notice('Cambio guardado.');
    } catch (err) { setError(err?.message || 'No se pudo guardar el cambio.'); notice(err?.message || 'No se pudo guardar el cambio.', 'error'); }
  };

  const toggle = async (item) => {
    try {
      const payload = await updateAction(item.id, { status: item.status === 'completed' ? 'pending' : 'completed' });
      setItems((current) => current.map((entry) => entry.id === item.id ? payload.action : entry));
      finishMutation(payload);
      notice(item.status === 'completed' ? 'Acción reabierta.' : 'Acción completada.');
    } catch (err) { setError(err?.message || 'No se pudo actualizar la acción.'); notice(err?.message || 'No se pudo actualizar la acción.', 'error'); }
  };

  const remove = async (item) => {
    const noun = item.kind === 'note' ? 'esta nota' : 'esta acción';
    if (!window.confirm(`¿Eliminar ${noun}? Esta acción no se puede deshacer.`)) return;
    try {
      const payload = await deleteAction(item.id);
      setItems((current) => current.filter((entry) => entry.id !== item.id));
      if (editing?.id === item.id) setEditing(null);
      finishMutation(payload);
      notice(noun === 'esta nota' ? 'Nota eliminada.' : 'Acción eliminada.', 'destructive-success');
    } catch (err) { setError(err?.message || 'No se pudo eliminar el registro.'); notice(err?.message || 'No se pudo eliminar el registro.', 'error'); }
  };

  const addMilestone = async () => {
    if (!newMilestone.title.trim()) { setMilestoneTitleError('Este campo es obligatorio'); return; }
    try {
      const { milestone } = await createMilestone(type, id, { title: newMilestone.title.trim(), dueDate: newMilestone.dueDate });
      const next = [...milestones, milestone].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title));
      setMilestones(next);
      publishMilestones(next);
      setNewMilestone({ title: '', dueDate: '' });
      setMilestoneTitleError('');
      finishMutation();
      onMilestoneMutation?.();
      notice('Hito creado.');
    } catch (err) { setError(err?.message || 'No se pudo crear el hito.'); notice(err?.message || 'No se pudo crear el hito.', 'error'); }
  };

  const saveMilestone = async () => {
    if (!editingMilestone) return;
    if (!editingMilestone.title.trim()) { setEditMilestoneTitleError('Este campo es obligatorio'); return; }
    const current = milestones.find((item) => item.id === editingMilestone.id);
    try {
      const result = await updateIfChanged(current, editingMilestone, getMilestoneEditPayload, (update) => updateMilestone(editingMilestone.id, update));
      if (!result.changed) {
        setEditingMilestone(null);
        setEditMilestoneTitleError('');
        setError('');
        return;
      }
      const { milestone } = result.result;
      const next = milestones.map((item) => item.id === milestone.id ? milestone : item);
      setMilestones(next);
      publishMilestones(next);
      setEditingMilestone(null);
      setEditMilestoneTitleError('');
      finishMutation();
      onMilestoneMutation?.();
      notice('Hito actualizado.');
    } catch (err) { setError(err?.message || 'No se pudo actualizar el hito.'); notice(err?.message || 'No se pudo actualizar el hito.', 'error'); }
  };

  const removeMilestone = async (milestone) => {
    if (!window.confirm(`¿Eliminar el hito «${milestone.title}»? Las acciones vinculadas quedarán sin hito.`)) return;
    try {
      await deleteMilestone(milestone.id);
      const next = milestones.filter((item) => item.id !== milestone.id);
      setMilestones(next);
      publishMilestones(next);
      setItems((current) => current.map((item) => item.milestoneId === milestone.id ? { ...item, milestoneId: '', milestoneTitle: '' } : item));
      setEditing((current) => current?.milestoneId === milestone.id ? { ...current, milestoneId: '' } : current);
      finishMutation();
      onMilestoneMutation?.();
      notice('Hito eliminado.', 'destructive-success');
    } catch (err) { setError(err?.message || 'No se pudo eliminar el hito.'); notice(err?.message || 'No se pudo eliminar el hito.', 'error'); }
  };

  const toggleMilestone = async (milestone) => {
    const completed = !milestone.completed;
    try {
      const { milestone: updated } = await updateMilestone(milestone.id, { completed });
      const next = milestones.map((item) => item.id === updated.id ? updated : item);
      setMilestones(next);
      publishMilestones(next);
      finishMutation();
      onMilestoneMutation?.();
      notice(completed ? 'Hito completado.' : 'Hito reabierto.');
    } catch (err) { setError(err?.message || 'No se pudo actualizar el hito.'); notice(err?.message || 'No se pudo actualizar el hito.', 'error'); }
  };

  const addComment = async (item) => {
    const commentText = (commentTexts[item.id] || '').trim();
    if (!commentText) return;
    try {
      const { comment } = await createActionComment(item.id, { text: commentText });
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, comments: [...(entry.comments || []), comment] } : entry));
      setCommentTexts((current) => ({ ...current, [item.id]: '' }));
      finishMutation();
      notice('Comentario publicado.');
    } catch (err) { setError(err?.message || 'No se pudo guardar el comentario.'); notice(err?.message || 'No se pudo guardar el comentario.', 'error'); }
  };

  const handleEnter = (event, submit) => {
    if (event.key === 'Enter' && event.target.tagName !== 'TEXTAREA') { event.preventDefault(); event.stopPropagation(); submit(); }
  };
  const notes = items.filter((item) => item.kind === 'note');
  const pending = items.filter((item) => item.kind === 'action' && item.status === 'pending');
  const done = items.filter((item) => item.kind === 'action' && item.status === 'completed');
  const milestoneOptions = milestones.map((item) => <option key={item.id} value={item.id}>{item.title}{item.dueDate ? ` · ${item.dueDate}` : ''}</option>);

  const renderItem = (item) => {
    const isEditing = editing?.id === item.id;
    const overdue = item.status === 'pending' && item.dueDate && item.dueDate < today;
    return <li key={item.id}>
      <div className="action-content">
        {isEditing ? <div className="action-edit-form">
          <input autoFocus value={editing.text} aria-invalid={editTextError ? 'true' : undefined} onChange={(event) => { if (event.target.value.trim()) setEditTextError(''); setEditing((current) => ({ ...current, text: event.target.value })); }} aria-label="Editar texto" />
          {editTextError && <span className="field-error">{editTextError}</span>}
          {item.kind === 'action' && <>
            <label className="action-due">Fecha<input type="date" value={editing.dueDate} onChange={(event) => setEditing((current) => ({ ...current, dueDate: event.target.value }))} /></label>
            <label className="action-due">Estado<select value={editing.status} onChange={(event) => setEditing((current) => ({ ...current, status: event.target.value }))}><option value="pending">Pendiente</option><option value="completed">Completada</option></select></label>
            {supportsMilestones && <label className="action-due">Hito<select value={editing.milestoneId} onChange={(event) => setEditing((current) => ({ ...current, milestoneId: event.target.value }))}><option value="">Sin hito</option>{milestoneOptions}</select></label>}
          </>}
          <span className="action-edit-buttons"><button type="button" className="button button-secondary" onClick={() => setEditing(null)}>Cancelar</button><button type="button" className="button button-primary" onClick={saveEdit}>Guardar</button></span>
        </div> : <>
          <strong className={item.status === 'completed' ? 'completed-action' : ''}>{item.text}</strong>
          <small>{item.userName} · {new Date(item.createdAt).toLocaleString('es-ES')}</small>
          {item.dueDate && <small className={`action-due${overdue ? ' action-due-overdue' : ''}`}>Fecha: {item.dueDate}{overdue ? ' · Vencida' : ''}</small>}
          {item.milestoneTitle && <small>Hito: {item.milestoneTitle}</small>}
          {(item.comments || []).length > 0 && <ul className="action-comments">{item.comments.map((comment) => <li key={comment.id}><span>{comment.text}</span><small>{comment.userName} · {new Date(comment.createdAt).toLocaleString('es-ES')}</small></li>)}</ul>}
          {item.kind === 'action' && <div className="comment-entry"><input aria-label={`Comentario para ${item.text}`} value={commentTexts[item.id] || ''} onChange={(event) => setCommentTexts((current) => ({ ...current, [item.id]: event.target.value }))} onKeyDown={(event) => handleEnter(event, () => addComment(item))} placeholder="Añade un comentario" maxLength="500" /><button type="button" className="button button-secondary" onClick={() => addComment(item)}>Comentar</button></div>}
          {canEdit && <div className="action-item-controls"><button type="button" className="inline-link" onClick={() => { setEditTextError(''); setEditing({ id: item.id, kind: item.kind, text: item.text, dueDate: item.dueDate || '', status: item.status, milestoneId: item.milestoneId || '' }); }}>Editar</button><button type="button" className="inline-link comment-delete" onClick={() => remove(item)}>Eliminar</button></div>}
        </>}
      </div>
      {canEdit && !isEditing && item.kind === 'action' && <button type="button" className="button button-secondary action-toggle" onClick={() => void toggle(item)}>{item.status === 'completed' ? 'Reabrir' : 'Completar'}</button>}
    </li>;
  };

  return <section className="record-actions">
    <h3>Notas y acciones</h3>
    {supportsMilestones && <section className="action-group opportunity-milestones"><h4>Hitos</h4>
      {canEdit && <div className="action-entry action-entry-dated"><input value={newMilestone.title} aria-invalid={milestoneTitleError ? 'true' : undefined} onChange={(event) => { if (event.target.value.trim()) setMilestoneTitleError(''); setNewMilestone((current) => ({ ...current, title: event.target.value })); }} placeholder="Nombre del hito" maxLength="200" /><label className="action-entry-date">Fecha<input type="date" value={newMilestone.dueDate} onChange={(event) => setNewMilestone((current) => ({ ...current, dueDate: event.target.value }))} /></label><button type="button" className="button button-secondary" onClick={() => void addMilestone()}>Agregar hito</button></div>}
      {milestoneTitleError && <span className="field-error">{milestoneTitleError}</span>}
       {milestones.length > 0 && <ul className="action-list">{milestones.map((milestone) => <li key={milestone.id}><div className="action-content">{editingMilestone?.id === milestone.id ? <div className="action-edit-form"><input value={editingMilestone.title} aria-invalid={editMilestoneTitleError ? 'true' : undefined} onChange={(event) => { if (event.target.value.trim()) setEditMilestoneTitleError(''); setEditingMilestone((current) => ({ ...current, title: event.target.value })); }} /><input type="date" value={editingMilestone.dueDate} onChange={(event) => setEditingMilestone((current) => ({ ...current, dueDate: event.target.value }))} />{editMilestoneTitleError && <span className="field-error">{editMilestoneTitleError}</span>}<button type="button" className="button button-primary" onClick={() => void saveMilestone()}>Guardar</button><button type="button" className="button button-secondary" onClick={() => setEditingMilestone(null)}>Cancelar</button></div> : <><strong className={milestone.completed ? 'completed-action' : ''}>{milestone.title}</strong><small>{milestone.dueDate || 'Sin fecha'}{milestone.completed ? ' · Completado' : ''}</small>{canEdit && <div className="action-item-controls"><button type="button" className="button button-secondary" onClick={() => void toggleMilestone(milestone)}>{milestone.completed ? 'Reabrir' : 'Completar'}</button><button type="button" className="inline-link" onClick={() => { setEditMilestoneTitleError(''); setEditingMilestone({ ...milestone }); }}>Editar</button><button type="button" className="inline-link comment-delete" onClick={() => void removeMilestone(milestone)}>Eliminar</button></div>}</>}</div></li>)}</ul>}
      {milestones.length === 0 && <p className="empty-actions">Todavía no hay hitos.</p>}
    </section>}
    {canEdit && <div className={`action-entry${kind === 'action' ? ' action-entry-dated' : ''}`}>
      <select aria-label="Tipo de registro" value={kind} onChange={(event) => setKind(event.target.value)}><option value="action">Acción</option><option value="note">Nota</option></select>
      <input value={text} aria-invalid={actionTextError ? 'true' : undefined} onChange={(event) => { if (event.target.value.trim()) setActionTextError(''); setText(event.target.value); }} onKeyDown={(event) => handleEnter(event, add)} placeholder={kind === 'note' ? 'Escribe una nota' : 'Añade una acción'} maxLength="500" />
      {actionTextError && <span className="field-error">{actionTextError}</span>}
      {kind === 'action' && <label className="action-entry-date">Fecha<input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></label>}
      {kind === 'action' && supportsMilestones && <label className="action-entry-date">Hito<select value={milestoneId} onChange={(event) => setMilestoneId(event.target.value)}><option value="">Sin hito</option>{milestoneOptions}</select></label>}
      <button className="button button-secondary" type="button" onClick={() => void add()}>Añadir</button>
    </div>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <section className="action-group"><h4>Pendientes</h4>{pending.length ? <ul className="action-list">{pending.map(renderItem)}</ul> : <p className="empty-actions">No hay acciones pendientes.</p>}</section>
    <section className="action-group"><h4>Completadas</h4>{done.length ? <ul className="action-list">{done.map(renderItem)}</ul> : <p className="empty-actions">No hay acciones completadas.</p>}</section>
    <section className="action-group"><h4>Notas</h4>{notes.length ? <ul className="action-list">{notes.map(renderItem)}</ul> : <p className="empty-actions">No hay notas registradas.</p>}</section>
  </section>;
}
