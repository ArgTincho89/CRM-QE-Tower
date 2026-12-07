import { useEffect, useRef, useState } from 'react';
import { useNotice } from './NoticeContext.jsx';
import {
  anonymizeAdminUser, createAdminUser, createProfile, deleteProfile, exportAdminUserData, listAdminScopeOptions, listAdminUsers, listProfiles, resetAdminUserPassword, updateAdminUser, updateProfile,
} from './api.js';
import DataTable from './DataTable.jsx';
import { FormField, useFieldErrors } from './FormField.jsx';
import ResizableDialog from './ResizableDialog.jsx';
import { TabStrip, formatDateTime } from './OperationsUi.jsx';
import { usePermissions } from './PermissionsContext.jsx';
import {
  ADMIN_PROFILE_ID, DATA_SCOPES, DATA_SCOPE_LABELS, PERMISSION_ACTIONS, PERMISSION_ACTION_LABELS, PERMISSION_MODULES, isModuleAction, noPermissions, togglePermission,
} from './permissions.js';
import { PASSWORD_MIN_LENGTH, validateNewPassword } from './passwordPolicy.js';

const EYEBROW = 'USUARIOS Y PERFILES';
const TABS = [{ id: 'users', label: 'Usuarios' }, { id: 'profiles', label: 'Perfiles y permisos' }];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function useModalDialog() {
  const ref = useRef(null);
  useEffect(() => { ref.current?.showModal(); return () => { if (ref.current?.open) ref.current.close(); }; }, []);
  return ref;
}

/** Maps a server validation error to its field, or returns false. */
function showServerFieldError(fieldErrors, err, fields) {
  if (err?.status === 400 && err.field && fields.includes(err.field)) {
    fieldErrors.show({ [err.field]: err.message });
    return true;
  }
  return false;
}

/**
 * "Usuarios y perfiles": accounts (create, edit, reset password, activate/deactivate) and access
 * profiles with their module permission matrix. Lockout rules are enforced by the server; the UI
 * only shows them as messages.
 */
export default function UsersAdminPage({ currentUser, onActiveTabChange, onNavigateToTalent }) {
  const notice = useNotice();
  const { can } = usePermissions();
  const canEdit = can('users', 'edit');
  const canDelete = can('users', 'delete');
  const canExport = can('users', 'export');
  const canAnonymize = canDelete && currentUser?.profile?.id === ADMIN_PROFILE_ID;
  const [tab, setTab] = useState('users');
  const [users, setUsers] = useState({ records: [], loading: true, error: '' });
  const [profiles, setProfiles] = useState({ records: [], loading: true, error: '' });
  const [scopeOptions, setScopeOptions] = useState({ talents: [], towers: [], lobs: [], users: [] });
  const [editingUser, setEditingUser] = useState(null);
  const [resettingUser, setResettingUser] = useState(null);
  const [editingProfile, setEditingProfile] = useState(null);

  const reload = async () => {
    setUsers((current) => ({ ...current, loading: current.records.length === 0, error: '' }));
    setProfiles((current) => ({ ...current, loading: current.records.length === 0, error: '' }));
    try {
      const [userResult, profileResult, optionsResult] = await Promise.all([listAdminUsers(), listProfiles(), listAdminScopeOptions()]);
      setUsers({ records: userResult.users || [], loading: false, error: '' });
      setProfiles({ records: profileResult.profiles || [], loading: false, error: '' });
      setScopeOptions(optionsResult);
    } catch (err) {
      const message = err?.message || 'No se pudieron cargar los usuarios y perfiles.';
      setUsers((current) => ({ ...current, loading: false, error: message }));
      setProfiles((current) => ({ ...current, loading: false, error: message }));
    }
  };
  useEffect(() => { void reload(); }, []);
  useEffect(() => { onActiveTabChange?.(tab); }, [tab, onActiveTabChange]);

  const toggleActive = async (user) => {
    const question = user.active
      ? `¿Desactivar a ${user.name}? Su sesión se cerrará de inmediato y no podrá iniciar sesión hasta que se reactive.`
      : `¿Activar a ${user.name}? Podrá volver a iniciar sesión con su contraseña actual.`;
    if (!window.confirm(question)) return;
    try {
      await updateAdminUser(user.id, { active: !user.active });
      notice(user.active ? `Se desactivó a ${user.name}.` : `Se activó a ${user.name}.`);
      await reload();
    } catch (err) {
      notice(err?.message || 'No se pudo cambiar el estado del usuario.', 'error');
    }
  };

  const toggleLimited = async (user) => {
    const limited = !user.limited;
    const question = limited
      ? `¿Limitar a ${user.name}? Podrá iniciar sesión y consultar la información permitida por su perfil, pero no podrá crear, modificar, eliminar ni exportar datos.`
      : `¿Activar a ${user.name}? Se restaurarán los permisos de su perfil.`;
    if (!window.confirm(question)) return;
    try {
      await updateAdminUser(user.id, { limited });
      notice(limited ? `Se limitó la cuenta de ${user.name}.` : `Se activó la cuenta de ${user.name}.`);
      await reload();
    } catch (err) {
      notice(err?.message || 'No se pudo cambiar el estado limitado.', 'error');
    }
  };

  const exportUser = async (user) => {
    if (!window.confirm(`¿Exportar los datos de ${user.name}? La descarga quedará registrada en la auditoría.`)) return;
    try {
      const data = await exportAdminUserData(user.id);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `datos-usuario-${user.id}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notice(`Se exportaron los datos de ${user.name}.`);
    } catch (err) {
      notice(err?.message || 'No se pudieron exportar los datos.', 'error');
    }
  };

  const anonymize = async (user) => {
    const confirmed = window.confirm(`¿Anonimizar definitivamente a ${user.name}? Se eliminarán los datos personales de la cuenta y de la persona vinculada, se borrarán las referencias identificativas de sus registros, historial y comentarios, se cerrarán sus sesiones y se conservarán solo los identificadores necesarios para mantener los vínculos. La acción no se puede deshacer.`);
    if (!confirmed) return;
    try {
      await anonymizeAdminUser(user.id);
      notice(`Se anonimizaron los datos de ${user.name}.`, 'destructive-success');
      await reload();
    } catch (err) {
      notice(err?.message || 'No se pudo anonimizar la cuenta.', 'error');
    }
  };

  const removeProfile = async (profile) => {
    if (!window.confirm(`¿Eliminar definitivamente el perfil «${profile.name}»? Esta acción no se puede deshacer.`)) return;
    try {
      await deleteProfile(profile.id);
      notice(`Se eliminó el perfil «${profile.name}».`, 'destructive-success');
      await reload();
    } catch (err) {
      notice(err?.message || 'No se pudo eliminar el perfil.', 'error');
    }
  };

  const userColumns = [
    { id: 'user', label: 'Usuario', value: (row) => `${row.name} ${row.email}`, render: (row) => <div className="admin-user-identity"><strong>{row.name}</strong><span>{row.email}</span>{row.talentId && <button type="button" className="inline-link" onClick={() => onNavigateToTalent?.(row.talentId)}>Ver ficha de persona</button>}</div> },
    { id: 'profileName', label: 'Perfil', value: (row) => row.profileName, render: (row) => <select className="admin-inline-select" aria-label={`Perfil de ${row.name}`} value={row.profileId || ''} disabled={!canEdit || row.id === currentUser?.id || !row.active} onChange={async (event) => {
      try { await updateAdminUser(row.id, { profileId: event.target.value }); notice(`Se actualizó el perfil de ${row.name}.`); await reload(); }
      catch (err) { notice(err?.message || 'No se pudo actualizar el perfil.', 'error'); }
    }}><option value="">Sin perfil</option>{profiles.records.map((profile) => <option key={profile.id} value={profile.id} disabled={profile.id === ADMIN_PROFILE_ID && currentUser?.profile?.id !== ADMIN_PROFILE_ID}>{profile.name}</option>)}</select> },
    { id: 'state', label: 'Estado', value: (row) => (row.active ? row.limited ? 'Limitado' : 'Activo' : 'Desactivado'), render: (row) => <>
      <span className={`status-pill ${!row.active ? 'gray' : row.limited ? 'amber' : 'green'}`}>{!row.active ? 'Desactivado' : row.limited ? 'Limitado' : 'Activo'}</span>
      {row.mustChangePassword && <span className="status-pill amber" title="Debe cambiar la contraseña en su próximo acceso">Cambio de contraseña pendiente</span>}
    </> },
    { id: 'lastAccessAt', label: 'Último acceso', value: (row) => row.lastAccessAt, render: (row) => (row.lastAccessAt ? formatDateTime(row.lastAccessAt) : '—') },
  ];
  const userActions = {
    label: 'Acciones',
    className: 'admin-user-actions',
    render: (row) => row.id === currentUser?.id ? <span className="muted-text">Tu cuenta</span> : <div className="admin-user-actions-inline">
      {canExport && <button type="button" className="inline-link" onClick={() => void exportUser(row)}>Exportar datos</button>}
      {canEdit && row.active && <button type="button" className="inline-link" onClick={() => void toggleLimited(row)}>{row.limited ? 'Activar' : 'Limitar'}</button>}
      {canEdit && <button type="button" className="inline-link" onClick={() => setEditingUser(row)}>Editar</button>}
      {canEdit && <button type="button" className="inline-link" onClick={() => setResettingUser(row)}>Restablecer contraseña</button>}
      {canEdit && <button type="button" className={`inline-link${row.active ? ' button-danger' : ''}`} onClick={() => void toggleActive(row)}>{row.active ? 'Desactivar' : 'Activar'}</button>}
      {canAnonymize && <button type="button" className="inline-link button-danger" onClick={() => void anonymize(row)}>Anonimizar</button>}
      {!canEdit && !canDelete && <span className="muted-text">—</span>}
    </div>,
  };

  const profileColumns = [
    { id: 'name', label: 'Nombre', value: (row) => row.name },
    { id: 'description', label: 'Descripción', value: (row) => row.description, cellClassName: 'ops-wrap' },
    { id: 'userCount', label: 'N.º usuarios', type: 'number', value: (row) => row.userCount },
    { id: 'isSystem', label: 'Sistema', value: (row) => (row.isSystem ? 'Sí' : 'No'), render: (row) => (row.isSystem ? <span className="status-pill violet">Sistema</span> : 'No') },
  ];
  const profileActions = {
    label: 'Acciones',
    className: 'master-actions',
    render: (row) => <>
      <button type="button" className="button button-secondary" onClick={() => setEditingProfile(row)}>{canEdit && !row.locked ? 'Editar' : 'Ver'}</button>
      {canDelete && !row.isSystem && <button type="button" className="button button-secondary button-danger" onClick={() => void removeProfile(row)} title={row.userCount > 0 ? `Tiene ${row.userCount} ${row.userCount === 1 ? 'usuario asignado' : 'usuarios asignados'}` : undefined}>Eliminar</button>}
    </>,
  };

  const renderState = (state, emptyMessage, table) => {
    if (state.loading) return <p className="empty-state" role="status">Cargando…</p>;
    if (state.error) return <div className="board-state"><p>{state.error}</p><button type="button" className="button button-secondary" onClick={() => void reload()}>Reintentar</button></div>;
    return <>{table}{state.records.length === 0 && <p className="empty-state">{emptyMessage}</p>}</>;
  };

  return <>
    <TabStrip tabs={[{ ...TABS[0], label: <>Usuarios <span className="tab-count-badge">{users.records.filter((row) => row.active).length}</span></> }, TABS[1]]} active={tab} onSelect={setTab} label="Usuarios y perfiles">
      {tab === 'users' && <section className="secondary-panel">
        <div className="secondary-panel-heading">
          <div><h2>Usuarios</h2><p>Gestiona las cuentas de acceso, el perfil y las asignaciones explícitas a una persona, towers, LoB y equipo.</p></div>
          <span className="record-count">{users.records.filter((row) => row.active).length} activos</span>
        </div>
        {canEdit && <div className="ops-toolbar"><span /><button type="button" className="button button-primary" disabled={profiles.loading || profiles.records.length === 0} onClick={() => setEditingUser({})}>+ Dar de alta un usuario</button></div>}
        <div className="table-wrap ops-table-wrap">
          {renderState(users, 'Todavía no hay usuarios.', <DataTable tableId="admin-users" className="data-table secondary-table" columns={userColumns} rows={users.records} actions={userActions} />)}
        </div>
      </section>}
      {tab === 'profiles' && <section className="secondary-panel">
        <div className="secondary-panel-heading">
          <div><h2>Perfiles y permisos</h2><p>Los permisos y alcances se aplican en el servidor en la siguiente petición. Edita cualquier perfil desde su encabezado en la matriz.</p></div>
          <span className="record-count">{profiles.records.length} perfiles</span>
        </div>
        <p className="permission-legend"><strong>L</strong> = Leer · <strong>E</strong> = Editar · <strong>B</strong> = Borrar · <strong>X</strong> = Exportar · <strong>—</strong> = Sin acceso</p>
        {profiles.loading ? <p className="empty-state" role="status">Cargando…</p> : profiles.error ? <p className="form-error" role="alert">{profiles.error}</p> : <div className="table-wrap ops-table-wrap">
          <table className="data-table permission-comparison-matrix">
            <caption className="sr-only">Comparación de permisos por módulo y perfil</caption>
            <thead><tr><th scope="col">Módulo</th>{profiles.records.map((profile) => <th key={profile.id} scope="col"><span>{profile.name}</span><button type="button" className="inline-link" onClick={() => setEditingProfile(profile)}>{canEdit && !profile.locked ? 'Editar' : 'Ver'}</button></th>)}</tr></thead>
            <tbody>{PERMISSION_MODULES.map((module) => <tr key={module.id}><th scope="row">{module.label}</th>{profiles.records.map((profile) => {
              const grants = PERMISSION_ACTIONS.filter((action) => isModuleAction(module.id, action) && profile.permissions?.[module.id]?.[action]);
              const letters = grants.map((action) => ({ view: 'L', edit: 'E', delete: 'B', export: 'X' })[action]);
              const scope = profile.scopes?.[module.id] || 'global';
              return <td key={profile.id} className="permission-comparison-cell"><span>{letters.length ? letters.join(' ') : '—'}</span>{letters.length > 0 && scope !== 'global' && <small>{DATA_SCOPE_LABELS[scope] || scope}</small>}</td>;
            })}</tr>)}</tbody>
          </table>
        </div>}
        {canEdit && <div className="ops-toolbar"><span /><button type="button" className="button button-primary" onClick={() => setEditingProfile({ permissions: noPermissions() })}>+ Nuevo perfil</button></div>}
        <div className="table-wrap ops-table-wrap">
          {renderState(profiles, 'Todavía no hay perfiles.', <DataTable tableId="admin-profiles" className="data-table secondary-table" columns={profileColumns} rows={profiles.records} actions={profileActions} />)}
        </div>
      </section>}
    </TabStrip>
    {editingUser && <UserDialog user={editingUser} profiles={profiles.records} scopeOptions={scopeOptions} currentUser={currentUser} onClose={() => setEditingUser(null)}
      onSaved={async (message) => { setEditingUser(null); notice(message); await reload(); }} />}
    {resettingUser && <ResetPasswordDialog user={resettingUser} onClose={() => setResettingUser(null)}
      onSaved={async () => { const name = resettingUser.name; setResettingUser(null); notice(`Contraseña de ${name} restablecida. Deberá cambiarla al iniciar sesión.`); await reload(); }} />}
    {editingProfile && <ProfileDialog profile={editingProfile} readOnly={!canEdit || Boolean(editingProfile.locked)} onClose={() => setEditingProfile(null)}
      onSaved={async (message) => { setEditingProfile(null); notice(message); await reload(); }} />}
  </>;
}

function UserDialog({ user, profiles, scopeOptions, currentUser, onClose, onSaved }) {
  const isNew = !user.id;
  const dialogRef = useModalDialog();
  const fieldErrors = useFieldErrors();
  const [values, setValues] = useState({ name: user.name || '', email: user.email || '', profileId: user.profileId || '', password: '', active: user.active ?? true,
    talentId: user.talentId || '', towerIds: user.scopeAssignments?.towerIds || [], lobIds: user.scopeAssignments?.lobIds || [], teamMemberIds: user.scopeAssignments?.teamMemberIds || [] });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const isSelf = user.id && user.id === currentUser?.id;
  const setValue = (field, value) => { fieldErrors.clear(field); setValues((current) => ({ ...current, [field]: value })); };
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    const errors = {};
    if (!values.name.trim()) errors.name = 'Este campo es obligatorio';
    if (!values.email.trim()) errors.email = 'Este campo es obligatorio';
    else if (!EMAIL_PATTERN.test(values.email.trim())) errors.email = 'El email no tiene un formato válido.';
    if (!values.profileId) errors.profileId = 'Este campo es obligatorio';
    if (isNew) {
      const passwordError = validateNewPassword(values.password);
      if (passwordError) errors.password = passwordError;
    }
    if (fieldErrors.show(errors)) return;
    setSaving(true);
    try {
      if (isNew) {
        await createAdminUser({ name: values.name.trim(), email: values.email.trim(), profileId: values.profileId, password: values.password,
          talentId: values.talentId, towerIds: values.towerIds, lobIds: values.lobIds, teamMemberIds: values.teamMemberIds });
        await onSaved(`Se creó el usuario ${values.name.trim()}. Deberá cambiar la contraseña inicial al iniciar sesión.`);
      } else {
        await updateAdminUser(user.id, { name: values.name.trim(), email: values.email.trim(), profileId: values.profileId,
          talentId: values.talentId, towerIds: values.towerIds, lobIds: values.lobIds, teamMemberIds: values.teamMemberIds });
        await onSaved('Usuario guardado correctamente.');
      }
    } catch (err) {
      if (!showServerFieldError(fieldErrors, err, ['name', 'email', 'profileId', 'password'])) setError(err?.message || 'No se pudo guardar el usuario.');
    } finally {
      setSaving(false);
    }
  };
  return <ResizableDialog kind="admin-user" ref={dialogRef} className="opportunity-dialog compact-dialog admin-user-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">{EYEBROW}</span><h2>{isNew ? 'Nuevo usuario' : 'Editar usuario'}</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>
      <div className="form-grid">
        <FormField form={fieldErrors} field="name" label="Nombre" required className="wide"><input autoFocus value={values.name} maxLength="80" onChange={(event) => setValue('name', event.target.value)} {...fieldErrors.fieldProps('name')} /></FormField>
        <FormField form={fieldErrors} field="email" label="Email" required className="wide"><input type="email" value={values.email} autoComplete="off" onChange={(event) => setValue('email', event.target.value)} {...fieldErrors.fieldProps('email')} /></FormField>
        <FormField form={fieldErrors} field="profileId" label="Perfil" required className="wide">
          <select value={values.profileId} onChange={(event) => setValue('profileId', event.target.value)} {...fieldErrors.fieldProps('profileId')}>
            <option value="">Selecciona un perfil</option>
            {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
          </select>
          {isSelf && <span className="field-hint">No puedes quitarte el acceso a Usuarios y perfiles ni desactivar tu propia cuenta.</span>}
          {values.profileId === ADMIN_PROFILE_ID && currentUser?.profile?.id !== ADMIN_PROFILE_ID && <span className="field-hint">Solo un Administrador puede asignar el perfil Administrador.</span>}
        </FormField>
        <FormField form={fieldErrors} field="talentId" label="Persona vinculada" className="wide">
          <select value={values.talentId} onChange={(event) => setValue('talentId', event.target.value)}><option value="">Sin vincular</option>{scopeOptions.talents.map((talent) => <option key={talent.id} value={talent.id}>{talent.name}</option>)}</select>
          <span className="field-hint">La relación se asigna manualmente. No se buscan coincidencias automáticas por correo o nombre.</span>
        </FormField>
        <FormField form={fieldErrors} field="towerIds" label="Towers asignadas">
          <select multiple value={values.towerIds} onChange={(event) => setValue('towerIds', Array.from(event.target.selectedOptions, (option) => option.value))}>{scopeOptions.towers.map((tower) => <option key={tower.id} value={tower.id}>{tower.name}{tower.status !== 'active' ? ' · Inactiva' : ''}</option>)}</select>
        </FormField>
        <FormField form={fieldErrors} field="lobIds" label="LoB asignadas">
          <select multiple value={values.lobIds} onChange={(event) => setValue('lobIds', Array.from(event.target.selectedOptions, (option) => option.value))}>{scopeOptions.lobs.map((lob) => <option key={lob.id} value={lob.id}>{lob.name}{lob.status !== 'active' ? ' · Inactiva' : ''}</option>)}</select>
        </FormField>
        <FormField form={fieldErrors} field="teamMemberIds" label="Equipo asignado" className="wide">
          <select multiple value={values.teamMemberIds} onChange={(event) => setValue('teamMemberIds', Array.from(event.target.selectedOptions, (option) => option.value))}>{scopeOptions.users.filter((item) => item.id !== user.id).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.email}{!item.active ? ' · Desactivado' : ''}</option>)}</select>
          <span className="field-hint">Cada integrante puede pertenecer a un único equipo. La relación se guarda por identificador de cuenta.</span>
        </FormField>
        {isNew && <FormField form={fieldErrors} field="password" label="Contraseña inicial" required className="wide">
          <input type="password" value={values.password} autoComplete="new-password" onChange={(event) => setValue('password', event.target.value)} {...fieldErrors.fieldProps('password')} />
          <span className="field-hint">Mínimo {PASSWORD_MIN_LENGTH} caracteres. El usuario deberá cambiarla al iniciar sesión por primera vez.</span>
        </FormField>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>Cancelar</button><button className="button button-primary" type="submit" disabled={saving}>{isNew ? 'Crear usuario' : 'Guardar cambios'}</button></div>
    </form>
  </ResizableDialog>;
}

function ResetPasswordDialog({ user, onClose, onSaved }) {
  const dialogRef = useModalDialog();
  const fieldErrors = useFieldErrors();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    const passwordError = validateNewPassword(password);
    if (fieldErrors.show(passwordError ? { password: passwordError } : {})) return;
    setSaving(true);
    try {
      await resetAdminUserPassword(user.id, { password });
      await onSaved();
    } catch (err) {
      if (!showServerFieldError(fieldErrors, err, ['password'])) setError(err?.message || 'No se pudo restablecer la contraseña.');
    } finally {
      setSaving(false);
    }
  };
  return <ResizableDialog kind="admin-reset-password" ref={dialogRef} className="opportunity-dialog compact-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">{EYEBROW}</span><h2>Restablecer contraseña</h2><p>{user.name} · {user.email}</p></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>
      <div className="form-grid">
        <FormField form={fieldErrors} field="password" label="Contraseña temporal" required className="wide">
          <input type="password" autoFocus value={password} autoComplete="new-password" onChange={(event) => { fieldErrors.clear('password'); setPassword(event.target.value); }} {...fieldErrors.fieldProps('password')} />
          <span className="field-hint">Mínimo {PASSWORD_MIN_LENGTH} caracteres. Se cerrarán sus sesiones abiertas y deberá cambiarla al iniciar sesión.</span>
        </FormField>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>Cancelar</button><button className="button button-primary" type="submit" disabled={saving}>Restablecer contraseña</button></div>
    </form>
  </ResizableDialog>;
}

/** Profile form with the permission matrix: rows = modules, columns = actions. */
function ProfileDialog({ profile, readOnly, onClose, onSaved }) {
  const isNew = !profile.id;
  const dialogRef = useModalDialog();
  const fieldErrors = useFieldErrors();
  const [values, setValues] = useState({ name: profile.name || '', description: profile.description || '', permissions: profile.permissions || noPermissions(), scopes: profile.scopes || {} });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const nameLocked = readOnly || Boolean(profile.isSystem);
  const toggle = (moduleId, action, checked) => setValues((current) => ({ ...current, permissions: togglePermission(current.permissions, moduleId, action, checked) }));
  const submit = async (event) => {
    event.preventDefault();
    if (readOnly) { onClose(); return; }
    setError('');
    if (fieldErrors.show(values.name.trim() ? {} : { name: 'Este campo es obligatorio' })) return;
    setSaving(true);
    const payload = { description: values.description.trim(), permissions: values.permissions, scopes: values.scopes, ...(profile.isSystem ? {} : { name: values.name.trim() }) };
    try {
      if (isNew) await createProfile(payload);
      else await updateProfile(profile.id, payload);
      await onSaved(isNew ? `Se creó el perfil «${values.name.trim()}».` : 'Perfil guardado correctamente. Los cambios se aplican en la siguiente petición de cada usuario.');
    } catch (err) {
      if (!showServerFieldError(fieldErrors, err, ['name', 'description'])) setError(err?.message || 'No se pudo guardar el perfil.');
    } finally {
      setSaving(false);
    }
  };
  return <ResizableDialog kind="admin-profile" ref={dialogRef} className="opportunity-dialog profile-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">{EYEBROW}</span><h2>{isNew ? 'Nuevo perfil' : readOnly ? `Perfil ${profile.name}` : 'Editar perfil'}</h2>
        {profile.locked && <p className="read-only-note">Perfil de sistema protegido: conserva siempre todos los permisos y no se puede eliminar.</p>}
        {!profile.locked && readOnly && <p className="read-only-note">Solo lectura: tu perfil no permite modificar perfiles.</p>}
      </div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>
      <div className="form-grid">
        <FormField form={fieldErrors} field="name" label="Nombre" required className="wide"><input value={values.name} maxLength="60" disabled={nameLocked} onChange={(event) => { fieldErrors.clear('name'); setValues((current) => ({ ...current, name: event.target.value })); }} {...fieldErrors.fieldProps('name')} />{profile.isSystem && <span className="field-hint">Los perfiles de sistema no se pueden renombrar.</span>}</FormField>
        <FormField form={fieldErrors} field="description" label="Descripción" className="wide"><textarea rows="2" maxLength="300" value={values.description} disabled={readOnly} onChange={(event) => setValues((current) => ({ ...current, description: event.target.value }))} /></FormField>
      </div>
      <fieldset className="permission-matrix-fieldset" disabled={readOnly || profile.locked}>
        <legend>Permisos por módulo</legend>
        <p className="field-hint">Crear/Editar, Eliminar y Exportar incluyen siempre Ver. Inicio está disponible para todos los usuarios. Las celdas sin casilla no aplican al módulo.</p>
        <div className="table-wrap">
          <table className="data-table permission-matrix">
            <caption className="sr-only">Permisos del perfil por módulo y acción</caption>
            <thead><tr><th scope="col">Módulo</th>{PERMISSION_ACTIONS.map((action) => <th key={action} scope="col" className="permission-cell">{PERMISSION_ACTION_LABELS[action]}</th>)}</tr></thead>
            <tbody>{PERMISSION_MODULES.map((module) => <tr key={module.id}>
              <th scope="row">{module.label}</th>
              {PERMISSION_ACTIONS.map((action) => <td key={action} className="permission-cell">
                {isModuleAction(module.id, action)
                  ? <input type="checkbox" checked={Boolean(values.permissions?.[module.id]?.[action])} onChange={(event) => toggle(module.id, action, event.target.checked)}
                    aria-label={`${PERMISSION_ACTION_LABELS[action]} en ${module.label}`} />
                  : <span className="permission-na" aria-label="No aplica">—</span>}
              </td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </fieldset>
      <fieldset className="permission-scope-fieldset" disabled={readOnly || profile.locked}>
        <legend>Alcance de datos</legend>
        <p className="field-hint">El servidor aplica estos alcances a listados, búsquedas, relaciones, calendario, informes y operaciones por identificador.</p>
        <div className="table-wrap"><table className="data-table permission-scope-table"><thead><tr><th scope="col">Módulo</th><th scope="col">Alcance</th></tr></thead><tbody>
          {PERMISSION_MODULES.map((module) => <tr key={module.id}><th scope="row">{module.label}</th><td><select value={values.scopes?.[module.id] || 'global'} onChange={(event) => setValues((current) => ({ ...current, scopes: { ...current.scopes, [module.id]: event.target.value } }))} aria-label={`Alcance de ${module.label}`}>
            {DATA_SCOPES.map((scope) => <option key={scope} value={scope}>{scope === 'global' ? 'Global' : scope === 'towers' ? 'Sus towers y LoB asignadas' : scope === 'team' ? 'Su equipo' : 'Su propio registro'}</option>)}
          </select></td></tr>)}
        </tbody></table></div>
      </fieldset>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary" type="submit" disabled={saving}>{isNew ? 'Crear perfil' : 'Guardar cambios'}</button>}</div>
    </form>
  </ResizableDialog>;
}
