import { useEffect, useRef, useState } from 'react';
import { useNotice } from './NoticeContext.jsx';
import {
  createAdminUser, createProfile, deleteProfile, listAdminUsers, listProfiles, resetAdminUserPassword, updateAdminUser, updateProfile,
} from './api.js';
import DataTable from './DataTable.jsx';
import { FormField, useFieldErrors } from './FormField.jsx';
import ResizableDialog from './ResizableDialog.jsx';
import { TabStrip, formatDateTime } from './OperationsUi.jsx';
import { usePermissions } from './PermissionsContext.jsx';
import {
  ADMIN_PROFILE_ID, PERMISSION_ACTIONS, PERMISSION_ACTION_LABELS, PERMISSION_MODULES, isModuleAction, noPermissions, togglePermission,
} from './permissions.js';
import { PASSWORD_MIN_LENGTH, validateNewPassword } from './passwordPolicy.js';

const EYEBROW = 'USUARIOS Y PERFILES';
const TABS = [{ id: 'users', label: 'Usuarios' }, { id: 'profiles', label: 'Perfiles' }];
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
export default function UsersAdminPage({ currentUser }) {
  const notice = useNotice();
  const { can } = usePermissions();
  const canEdit = can('users', 'edit');
  const canDelete = can('users', 'delete');
  const [tab, setTab] = useState('users');
  const [users, setUsers] = useState({ records: [], loading: true, error: '' });
  const [profiles, setProfiles] = useState({ records: [], loading: true, error: '' });
  const [editingUser, setEditingUser] = useState(null);
  const [resettingUser, setResettingUser] = useState(null);
  const [editingProfile, setEditingProfile] = useState(null);

  const reload = async () => {
    setUsers((current) => ({ ...current, loading: current.records.length === 0, error: '' }));
    setProfiles((current) => ({ ...current, loading: current.records.length === 0, error: '' }));
    try {
      const [userResult, profileResult] = await Promise.all([listAdminUsers(), listProfiles()]);
      setUsers({ records: userResult.users || [], loading: false, error: '' });
      setProfiles({ records: profileResult.profiles || [], loading: false, error: '' });
    } catch (err) {
      const message = err?.message || 'No se pudieron cargar los usuarios y perfiles.';
      setUsers((current) => ({ ...current, loading: false, error: message }));
      setProfiles((current) => ({ ...current, loading: false, error: message }));
    }
  };
  useEffect(() => { void reload(); }, []);

  const toggleActive = async (user) => {
    const question = user.active
      ? `¿Desactivar a ${user.name}? Su sesión se cerrará de inmediato y no podrá iniciar sesión hasta que se reactive.`
      : `¿Reactivar a ${user.name}? Podrá volver a iniciar sesión con su contraseña actual.`;
    if (!window.confirm(question)) return;
    try {
      await updateAdminUser(user.id, { active: !user.active });
      notice(user.active ? `Se desactivó a ${user.name}.` : `Se reactivó a ${user.name}.`);
      await reload();
    } catch (err) {
      notice(err?.message || 'No se pudo cambiar el estado del usuario.', 'error');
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
    { id: 'name', label: 'Nombre', value: (row) => row.name },
    { id: 'email', label: 'Email', value: (row) => row.email },
    { id: 'profileName', label: 'Perfil', value: (row) => row.profileName, render: (row) => row.profileName || <span className="muted-text">Sin perfil</span> },
    { id: 'active', label: 'Estado', value: (row) => (row.active ? 'Activo' : 'Inactivo'), render: (row) => <>
      <span className={`status-pill ${row.active ? 'green' : 'gray'}`}>{row.active ? 'Activo' : 'Inactivo'}</span>
      {row.mustChangePassword && <span className="status-pill amber" title="Debe cambiar la contraseña en su próximo acceso">Cambio de contraseña pendiente</span>}
    </> },
    { id: 'lastAccessAt', label: 'Último acceso', type: 'date', value: (row) => row.lastAccessAt, render: (row) => (row.lastAccessAt ? formatDateTime(row.lastAccessAt) : '—') },
  ];
  const userActions = canEdit ? {
    label: 'Acciones',
    className: 'master-actions',
    render: (row) => <>
      <button type="button" className="button button-secondary" onClick={() => setEditingUser(row)}>Editar</button>
      {row.id !== currentUser?.id && <button type="button" className="button button-secondary" onClick={() => setResettingUser(row)}>Restablecer contraseña</button>}
      {row.id !== currentUser?.id && <button type="button" className={`button button-secondary${row.active ? ' button-danger' : ''}`} onClick={() => void toggleActive(row)}>{row.active ? 'Desactivar' : 'Activar'}</button>}
    </>,
  } : null;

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
    <TabStrip tabs={TABS} active={tab} onSelect={setTab} label="Usuarios y perfiles">
      {tab === 'users' && <section className="secondary-panel">
        <div className="secondary-panel-heading">
          <div><h2>Usuarios</h2><p>Cuentas con acceso a la aplicación. Cada usuario tiene un perfil que define los módulos y acciones permitidos. Desactivar una cuenta cierra sus sesiones de inmediato.</p></div>
          <span className="record-count">{users.records.length} usuarios</span>
        </div>
        {canEdit && <div className="ops-toolbar"><span /><button type="button" className="button button-primary" onClick={() => setEditingUser({})}>+ Nuevo usuario</button></div>}
        <div className="table-wrap ops-table-wrap">
          {renderState(users, 'Todavía no hay usuarios.', <DataTable tableId="admin-users" className="data-table secondary-table" columns={userColumns} rows={users.records} actions={userActions} />)}
        </div>
      </section>}
      {tab === 'profiles' && <section className="secondary-panel">
        <div className="secondary-panel-heading">
          <div><h2>Perfiles</h2><p>Conjuntos de permisos por módulo (Ver, Crear/Editar, Eliminar, Exportar). Los perfiles de sistema no se pueden eliminar y el perfil Administrador conserva siempre todos los permisos.</p></div>
          <span className="record-count">{profiles.records.length} perfiles</span>
        </div>
        {canEdit && <div className="ops-toolbar"><span /><button type="button" className="button button-primary" onClick={() => setEditingProfile({ permissions: noPermissions() })}>+ Nuevo perfil</button></div>}
        <div className="table-wrap ops-table-wrap">
          {renderState(profiles, 'Todavía no hay perfiles.', <DataTable tableId="admin-profiles" className="data-table secondary-table" columns={profileColumns} rows={profiles.records} actions={profileActions} />)}
        </div>
      </section>}
    </TabStrip>
    {editingUser && <UserDialog user={editingUser} profiles={profiles.records} currentUser={currentUser} onClose={() => setEditingUser(null)}
      onSaved={async (message) => { setEditingUser(null); notice(message); await reload(); }} />}
    {resettingUser && <ResetPasswordDialog user={resettingUser} onClose={() => setResettingUser(null)}
      onSaved={async () => { const name = resettingUser.name; setResettingUser(null); notice(`Contraseña de ${name} restablecida. Deberá cambiarla al iniciar sesión.`); await reload(); }} />}
    {editingProfile && <ProfileDialog profile={editingProfile} readOnly={!canEdit || Boolean(editingProfile.locked)} onClose={() => setEditingProfile(null)}
      onSaved={async (message) => { setEditingProfile(null); notice(message); await reload(); }} />}
  </>;
}

function UserDialog({ user, profiles, currentUser, onClose, onSaved }) {
  const isNew = !user.id;
  const dialogRef = useModalDialog();
  const fieldErrors = useFieldErrors();
  const [values, setValues] = useState({ name: user.name || '', email: user.email || '', profileId: user.profileId || '', password: '', active: user.active ?? true });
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
        await createAdminUser({ name: values.name.trim(), email: values.email.trim(), profileId: values.profileId, password: values.password });
        await onSaved(`Se creó el usuario ${values.name.trim()}. Deberá cambiar la contraseña inicial al iniciar sesión.`);
      } else {
        await updateAdminUser(user.id, { name: values.name.trim(), email: values.email.trim(), profileId: values.profileId });
        await onSaved('Usuario guardado correctamente.');
      }
    } catch (err) {
      if (!showServerFieldError(fieldErrors, err, ['name', 'email', 'profileId', 'password'])) setError(err?.message || 'No se pudo guardar el usuario.');
    } finally {
      setSaving(false);
    }
  };
  return <ResizableDialog kind="admin-user" ref={dialogRef} className="opportunity-dialog compact-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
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
  const [values, setValues] = useState({ name: profile.name || '', description: profile.description || '', permissions: profile.permissions || noPermissions() });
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
    const payload = { description: values.description.trim(), permissions: values.permissions, ...(profile.isSystem ? {} : { name: values.name.trim() }) };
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
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary" type="submit" disabled={saving}>{isNew ? 'Crear perfil' : 'Guardar cambios'}</button>}</div>
    </form>
  </ResizableDialog>;
}
