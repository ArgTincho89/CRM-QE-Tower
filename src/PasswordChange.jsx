import { useEffect, useRef, useState } from 'react';
import { changeOwnPassword } from './api.js';
import { FormField, useFieldErrors } from './FormField.jsx';
import ResizableDialog from './ResizableDialog.jsx';
import { PASSWORD_MIN_LENGTH, validatePasswordChange } from './passwordPolicy.js';

const FIELDS = ['currentPassword', 'newPassword', 'confirmPassword'];

/**
 * Own password form. The current password is always required, also in the forced change after
 * an administrator created the account or reset its password. Other sessions are closed by the
 * server; the current one stays open.
 */
function PasswordChangeForm({ heading = null, onDone, onCancel, cancelLabel = 'Cancelar', submitLabel = 'Cambiar contraseña', currentLabel = 'Contraseña actual' }) {
  const fieldErrors = useFieldErrors();
  const [values, setValues] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const setValue = (field, value) => { fieldErrors.clear(field); setValues((current) => ({ ...current, [field]: value })); };
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (fieldErrors.show(validatePasswordChange(values))) return;
    setSaving(true);
    try {
      await changeOwnPassword({ currentPassword: values.currentPassword, newPassword: values.newPassword });
      await onDone();
    } catch (err) {
      if (err?.status === 400 && FIELDS.includes(err.field)) fieldErrors.show({ [err.field]: err.message });
      else setError(err?.message || 'No se pudo cambiar la contraseña.');
    } finally {
      setSaving(false);
    }
  };
  const input = (field, autoComplete, extra = {}) => <input type="password" autoComplete={autoComplete} value={values[field]}
    onChange={(event) => setValue(field, event.target.value)} disabled={saving} {...fieldErrors.fieldProps(field)} {...extra} />;
  return <form className="password-change-form" onSubmit={submit} noValidate ref={fieldErrors.formRef}>
    {heading}
    <div className="form-grid">
      <FormField form={fieldErrors} field="currentPassword" label={currentLabel} required className="wide">{input('currentPassword', 'current-password', { autoFocus: true })}</FormField>
      <FormField form={fieldErrors} field="newPassword" label="Nueva contraseña" required className="wide">{input('newPassword', 'new-password')}<span className="field-hint">Mínimo {PASSWORD_MIN_LENGTH} caracteres y distinta de la actual.</span></FormField>
      <FormField form={fieldErrors} field="confirmPassword" label="Repite la nueva contraseña" required className="wide">{input('confirmPassword', 'new-password')}</FormField>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions">
      {onCancel && <button type="button" className="button button-secondary" onClick={onCancel} disabled={saving}>{cancelLabel}</button>}
      <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Guardando…' : submitLabel}</button>
    </div>
  </form>;
}

/** Full-screen step shown instead of the app while the account must change its password. */
export function ForcedPasswordChange({ user, version, onChanged, onLogout }) {
  return <div className="auth-shell">
    <section className="auth-card" aria-labelledby="password-change-title">
      <div className="auth-brand">
        <img className="brand-logo" src="/logo-seidor.jpeg" alt="SEIDOR" />
        <div className="auth-brand-text">
          <span className="eyebrow">SEIDOR · QUALITY ENGINEERING</span>
          <h1 id="password-change-title">Cambia tu contraseña</h1>
          <p>{user?.name ? `${user.name}, un` : 'Un'} administrador ha establecido una contraseña temporal para tu cuenta. Elige una nueva para continuar.</p>
          {version && <small className="auth-version">v{version}</small>}
        </div>
      </div>
      <PasswordChangeForm currentLabel="Contraseña temporal" submitLabel="Guardar y continuar" cancelLabel="Cerrar sesión" onCancel={onLogout} onDone={onChanged} />
    </section>
  </div>;
}

/** "Cambiar contraseña" dialog opened from Configuración. */
export function PasswordChangeDialog({ onClose, onChanged }) {
  const dialogRef = useRef(null);
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  return <ResizableDialog kind="password-change" ref={dialogRef} className="opportunity-dialog compact-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <PasswordChangeForm onCancel={onClose} onDone={onChanged}
      heading={<div className="dialog-heading"><div><span className="eyebrow">CONFIGURACIÓN</span><h2>Cambiar contraseña</h2><p>Se cerrarán tus otras sesiones abiertas; esta seguirá activa.</p></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>} />
  </ResizableDialog>;
}
