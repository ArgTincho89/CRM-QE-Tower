import { useEffect, useId, useRef, useState } from 'react';
import { useNotice } from './NoticeContext.jsx';
import DataTable from './DataTable.jsx';
import { WorkspaceLinksEditor } from './WorkspaceLinks.jsx';
import MultiSelect from './MultiSelect.jsx';
import { normalizeMultiSelectOptions } from './multiSelect.js';
import { FieldError, FormField, useFieldErrors } from './FormField.jsx';
import ResizableDialog from './ResizableDialog.jsx';
import { mapServerFieldError } from './formValidation.js';
import { createOperationRecord, deleteOperationRecord, getOperationRecordLinks, updateOperationRecord } from './api.js';
import { AMOUNT_CURRENCY, formatAmountInput } from './money.js';
import { isOpenActionRecord, toLocalIsoDate } from './calendar.js';
import { expiryCountdown } from './expiry.js';
import { useModuleAccess } from './PermissionsContext.jsx';

/**
 * Building blocks shared by the "People" and "Proyectos" pages: accessible tabs, a table panel
 * with search and a create button, and a record dialog generated from field definitions.
 */

/**
 * "Vence en X días" chip of a date (see expiryCountdown and its 'validity' / 'nextAction'
 * profiles); renders nothing when the profile has no chip for it (blank or invalid date, or a
 * validity date more than 90 days away). Visual only: sorting and exports keep using the raw date.
 */
export function ExpiryChip({ date, today = toLocalIsoDate(new Date()), profile = 'validity' }) {
  const countdown = expiryCountdown(date, today, profile);
  if (!countdown) return null;
  return <span className={`expiry-chip expiry-chip-${countdown.tone}`} title={countdown.title}>{countdown.label}<span className="sr-only"> ({String(date).slice(0, 10)})</span></span>;
}

/**
 * A date followed by its chip; `expiryDate` (the date itself by default) drives the chip and is
 * '' for records that must not show one (inactive, archived, closed or completed).
 */
export function DateWithExpiry({ date, expiryDate = date, today, profile = 'validity', empty = '—' }) {
  const text = String(date ?? '').trim();
  return <>{text || empty}<ExpiryChip date={expiryDate} today={today} profile={profile} /></>;
}

/** "Fecha próxima acción" with its chip, unless the record is archived (or listed as archived), closed or completed. */
export function NextActionDate({ record, recordType, archived = false, today, empty = '—' }) {
  return <DateWithExpiry date={record?.nextActionDate} expiryDate={!archived && isOpenActionRecord(recordType, record) ? record?.nextActionDate : ''} today={today} profile="nextAction" empty={empty} />;
}

/** WAI-ARIA tabs (arrow keys, Home/End) wrapping one tab panel. */
export function TabStrip({ tabs, active, onSelect, label, children, className = '' }) {
  const tabRefs = useRef({});
  const baseId = useId();
  const focusTab = (index) => {
    const next = tabs[(index + tabs.length) % tabs.length];
    onSelect(next.id);
    tabRefs.current[next.id]?.focus();
  };
  const handleKeyDown = (event) => {
    const index = tabs.findIndex((item) => item.id === active);
    if (event.key === 'ArrowRight') focusTab(index + 1);
    else if (event.key === 'ArrowLeft') focusTab(index - 1);
    else if (event.key === 'Home') focusTab(0);
    else if (event.key === 'End') focusTab(tabs.length - 1);
    else return;
    event.preventDefault();
  };
  return <section className={`master-data-page ${className}`.trim()}>
    <div className="master-data-tabs" role="tablist" aria-label={label} onKeyDown={handleKeyDown}>
      {tabs.map((item) => <button key={item.id} ref={(node) => { tabRefs.current[item.id] = node; }} type="button" role="tab" id={`${baseId}-tab-${item.id}`} aria-selected={item.id === active} aria-controls={`${baseId}-panel`} tabIndex={item.id === active ? 0 : -1} className={`master-data-tab${item.id === active ? ' active' : ''}`} onClick={() => onSelect(item.id)}>{item.label}</button>)}
    </div>
    <div className="master-data-panel" role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${active}`}>{children}</div>
  </section>;
}

/** Search input of a panel toolbar. */
export function SearchBox({ value, onChange, label, placeholder = 'Buscar…' }) {
  return <label className="ops-search"><span className="sr-only">{label}</span><input type="search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /></label>;
}

/** Shared heading for the CRM pages with a right-aligned action and filtered record summary. */
export function PageHeader({ title, subtitle, actions, countLabel }) {
  return <div className="page-heading">
    <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    <div className="page-heading-side">
      {actions && <div className="heading-actions">{actions}</div>}
      {countLabel && <span className="record-count page-heading-count">{countLabel}</span>}
    </div>
  </div>;
}

/**
 * Table panel: title, description, record count, search box, optional create button, notices and
 * the sortable/draggable DataTable with "Editar" / "Eliminar" actions.
 */
export function RecordPanel({ title, description, tableId, columns, rows, totalCount, query, onQueryChange, searchLabel, createLabel, onCreate: requestedCreate, onEdit, onDelete: requestedDelete, onAnonymize, onDetails, emptyMessage, loading = false, error = '', onRetry, onRowClick = null, rowAriaLabel = null, rowReorder: requestedReorder = null, countLabel = null, toolbarActions = null, showCount = true, showCreate = true, children }) {
  // The profile of the enclosing ModuleScope decides what can be created, edited or deleted.
  // Without "Crear/Editar" the edit button opens the same dialog read-only ("Ver").
  const access = useModuleAccess();
  const onCreate = access.canEdit ? requestedCreate : null;
  const onDelete = access.canDelete ? requestedDelete : null;
  const rowReorder = access.canEdit ? requestedReorder : null;
  const actions = onEdit || onDelete || onAnonymize || onDetails
    ? { label: 'Acciones', className: 'master-actions', render: (row) => <>{onDetails && <button type="button" className="button button-secondary" onClick={() => onDetails(row)}>Detalles</button>}{onEdit && <button type="button" className="button button-secondary" onClick={() => onEdit(row)}>{access.canEdit ? 'Editar' : 'Ver'}</button>}{onDelete && <button type="button" className="button button-secondary button-danger" onClick={() => onDelete(row)}>Eliminar</button>}{onAnonymize && <button type="button" className="button button-secondary button-danger" aria-label={`Anonimizar ${row.name || row.id}`} onClick={() => onAnonymize(row)}>Anonimizar</button>}</> }
    : null;
  return <section className="secondary-panel">
    <div className="secondary-panel-heading"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{showCount && <span className="record-count">{countLabel ?? (rows.length === totalCount ? `${totalCount} registros` : `${rows.length} de ${totalCount} registros`)}</span>}</div>
    <div className="ops-toolbar">
      <SearchBox value={query} onChange={onQueryChange} label={searchLabel || `Buscar en ${title}`} />
      {toolbarActions
        ? <div className="ops-toolbar-actions">{showCreate && onCreate && <button type="button" className="button button-primary" onClick={onCreate}>+ {createLabel}</button>}{toolbarActions}</div>
        : showCreate && onCreate && <button type="button" className="button button-primary" onClick={onCreate}>+ {createLabel}</button>}
    </div>
    {children}
    <div className="table-wrap ops-table-wrap">
      {loading
        ? <p className="empty-state" role="status">Cargando…</p>
        : error
          ? <div className="board-state"><p>{error}</p>{onRetry && <button type="button" className="button button-secondary" onClick={onRetry}>Reintentar</button>}</div>
          : <>
            <DataTable tableId={tableId} className="data-table secondary-table" columns={columns} rows={rows} actions={actions} onRowClick={onRowClick} rowAriaLabel={rowAriaLabel} rowReorder={rowReorder} />
            {rows.length === 0 && <p className="empty-state">{query.trim() ? 'No hay registros que coincidan con la búsqueda.' : emptyMessage}</p>}
          </>}
    </div>
  </section>;
}

/**
 * "Exportar" button with a dropdown menu of `options` ({ id, label, onSelect }). Closes on outside
 * click, Escape (returning focus to the button) or after choosing; arrow keys move between items.
 */
export function ExportMenu(props) {
  // Hidden for profiles without "Exportar" on the enclosing module.
  const access = useModuleAccess();
  return access.canExport ? <ExportMenuButton {...props} /> : null;
}

function ExportMenuButton({ options, disabled = false, label = 'Exportar' }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const itemRefs = useRef([]);
  const menuId = useId();
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => {
    if (!open) return undefined;
    itemRefs.current[0]?.focus();
    const handlePointer = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    const handleKey = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('touchstart', handlePointer);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('touchstart', handlePointer);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);
  const handleMenuKeyDown = (event) => {
    const items = itemRefs.current.filter(Boolean);
    const index = items.indexOf(document.activeElement);
    let next = null;
    if (event.key === 'ArrowDown') next = items[(index + 1) % items.length];
    else if (event.key === 'ArrowUp') next = items[(index - 1 + items.length) % items.length];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items[items.length - 1];
    else if (event.key === 'Tab') { setOpen(false); return; }
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  const choose = (option) => {
    setOpen(false);
    buttonRef.current?.focus();
    option.onSelect();
  };
  return <div className="export-menu" ref={rootRef}>
    <button ref={buttonRef} type="button" className="button button-secondary" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      disabled={disabled} onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); } }}>
      {label} <span className="export-menu-caret" aria-hidden="true">▾</span>
    </button>
    {open && <div className="export-menu-popup" role="menu" id={menuId} aria-label={label} onKeyDown={handleMenuKeyDown}>
      {options.map((option, index) => <button key={option.id} ref={(node) => { itemRefs.current[index] = node; }} type="button" role="menuitem" tabIndex={-1} onClick={() => choose(option)}>{option.label}</button>)}
    </div>}
  </div>;
}

const optionValue = (option) => (typeof option === 'object' ? String(option.value) : option);
const optionLabel = (option) => (typeof option === 'object' ? option.label : option);

/** Checkbox group with an "add another value" input (e.g. Testing Scope). */
function ChecklistField({ legend, options, selected, onChange, form, field }) {
  const [extra, setExtra] = useState('');
  const optionValueOf = (option) => (typeof option === 'object' ? String(option.value) : String(option));
  const optionLabelOf = (option) => (typeof option === 'object' ? option.label : option);
  const all = [...options, ...selected.filter((value) => !options.some((option) => optionValueOf(option).toLowerCase() === value.toLowerCase())).map((value) => ({ value, label: value }))];
  const toggle = (value) => onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  const add = () => {
    const value = extra.trim();
    if (value && !selected.some((item) => item.toLowerCase() === value.toLowerCase())) onChange([...selected, value]);
    setExtra('');
  };
  const invalid = Boolean(form?.errors[field]);
  return <fieldset className={`form-field wide ops-checklist${invalid ? ' has-error' : ''}`} aria-describedby={invalid ? form.errorId(field) : undefined}>
    <legend>{legend}</legend>
    <div className="ops-checklist-options">{all.map((option) => { const value = optionValueOf(option); return <label key={value} className="ops-check"><input type="checkbox" checked={selected.includes(value)} aria-invalid={invalid ? 'true' : undefined} onChange={() => toggle(value)} /> {optionLabelOf(option)}</label>; })}</div>
    <span className="ops-checklist-add"><input value={extra} onChange={(event) => setExtra(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} placeholder="Otro valor" aria-label={`Añadir otro valor a ${legend}`} /><button type="button" className="button button-secondary" onClick={add}>Añadir</button></span>
    {form && <FieldError form={form} field={field} />}
  </fieldset>;
}

/** Checkbox group over fixed `{ value, label }` options (no free text); the value is an id array. */
function MultiCheckField({ legend, options, selected, onChange, form, field, hint }) {
  const toggle = (value) => onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  const invalid = Boolean(form.errors[field]);
  return <fieldset className={`form-field wide ops-checklist${invalid ? ' has-error' : ''}`} aria-describedby={invalid ? form.errorId(field) : undefined}>
    <legend>{legend}</legend>
    {options.length === 0
      ? <p className="field-hint">No hay registros activos.</p>
      : <div className="ops-checklist-options">{options.map((option) => <label key={option.value} className="ops-check"><input type="checkbox" checked={selected.includes(option.value)} onChange={() => toggle(option.value)} aria-invalid={invalid ? 'true' : undefined} /> {option.label}</label>)}</div>}
    {hint && <span className="field-hint">{hint}</span>}
    <FieldError form={form} field={field} />
  </fieldset>;
}

/**
 * Create/edit dialog generated from `fields`: `{ id, label, type, options?, required?, wide?, hint?,
 * visible?(values), disabled?(values), compute?(values), onChange?(value, values) → patch }`.
 * `options` may be a function of the current values; select options with a `group` render inside
 * <optgroup>s (in the order given). Types: text, textarea, number, date, url, checkbox (boolean),
 * select, combo (free
 * text with suggestions), readonly, checklist, links (Workspace links editor), multicheck (ids from fixed options) and multiselect (the
 * same ids through an accessible dropdown with search).
 * `validate(values)` returns field errors; server errors with a `field` are mapped back too.
 * Optional `children` render below the fields (for reusable notes/actions panels).
 */
export function RecordDialog({ eyebrow, title, fields, initialValues, validate, formFields, toPayload = (values) => values, onSave, onClose, submitLabel = 'Guardar', className = '', children = null }) {
  // Without "Crear/Editar" on the enclosing module the record opens read-only.
  const readOnly = !useModuleAccess().canEdit;
  const [values, setValues] = useState(initialValues);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const fieldErrors = useFieldErrors();
  const dialogRef = useRef(null);
  const baseId = useId();
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  const setValue = (field, value) => {
    const requiredMissing = field.required && (field.type === 'checkbox' ? !value : Array.isArray(value) ? value.length === 0 : String(value ?? '').trim() === '');
    if (!requiredMissing) fieldErrors.clear(field.id);
    setValues((current) => ({ ...current, [field.id]: value, ...(field.onChange ? field.onChange(value, current) : {}) }));
  };
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    const errors = { ...(validate ? validate(values) : {}) };
    for (const field of fields.filter((item) => item.required && (!item.visible || item.visible(values)))) {
      const value = values[field.id];
      if (field.type === 'checkbox' ? !value : Array.isArray(value) ? value.length === 0 : String(value ?? '').trim() === '') errors[field.id] = 'Este campo es obligatorio';
    }
    if (fieldErrors.show(errors)) return;
    const payload = toPayload(values);
    if (sameFormData(toPayload(initialValues), payload)) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await onSave(payload);
      onClose();
    } catch (err) {
      const mapped = mapServerFieldError(err, formFields);
      if (mapped) fieldErrors.show(mapped);
      else setError(err?.message || 'No se pudo guardar el registro.');
    } finally {
      setSaving(false);
    }
  };
  const optionsOf = (field) => (typeof field.options === 'function' ? field.options(values) : field.options) || [];
  const renderControl = (field) => {
    const disabled = field.disabled ? Boolean(field.disabled(values)) : undefined;
    const common = { value: values[field.id] ?? '', onChange: (event) => setValue(field, event.target.value), required: field.required, disabled, ...fieldErrors.fieldProps(field.id) };
    if (field.type === 'textarea') return <textarea rows="3" {...common} />;
    if (field.type === 'select') {
      const renderOption = (option) => <option key={optionValue(option)} value={optionValue(option)}>{optionLabel(option)}</option>;
      const options = optionsOf(field);
      const groups = [...new Set(options.map((option) => (typeof option === 'object' ? option.group : undefined)).filter(Boolean))];
      return <select {...common}><option value="">{field.placeholder || 'Sin seleccionar'}</option>
        {groups.length === 0
          ? options.map(renderOption)
          : <>{options.filter((option) => typeof option !== 'object' || !option.group).map(renderOption)}
            {groups.map((group) => <optgroup key={group} label={group}>{options.filter((option) => typeof option === 'object' && option.group === group).map(renderOption)}</optgroup>)}</>}
      </select>;
    }
    if (field.type === 'combo') {
      const listId = `${baseId}-${field.id}-options`;
      return <><input {...common} list={listId} autoComplete="off" /><datalist id={listId}>{(field.options || []).map((option) => <option key={option} value={option} />)}</datalist></>;
    }
    if (field.type === 'date') return <input type="date" {...common} />;
    if (field.type === 'number') return <input inputMode="decimal" autoComplete="off" {...common} />;
    if (field.type === 'money') return <span className="amount-field"><input {...common} inputMode="decimal" autoComplete="off" placeholder={field.placeholder || '125.000,00'} onBlur={(event) => {
      const value = String(event.target.value ?? '').trim();
      if (/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value)) setValue(field, formatAmountInput(value));
    }} /><span className="amount-suffix" aria-hidden="true">{AMOUNT_CURRENCY}</span></span>;
    if (field.type === 'url') return <input type="url" inputMode="url" placeholder="https://" {...common} />;
    return <input {...common} />;
  };
  return <ResizableDialog kind="record-form" ref={dialogRef} className={`opportunity-dialog compact-dialog${className ? ` ${className}` : ''}`} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <form onSubmit={submit} noValidate ref={fieldErrors.formRef}>
      <div className="dialog-heading"><div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2>{readOnly && <p className="read-only-note">Solo lectura: tu perfil no permite modificar este registro.</p>}</div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>
      <fieldset className="dialog-fieldset" disabled={readOnly}>
      <div className="form-grid">
        {fields.filter((field) => !field.visible || field.visible(values)).map((field) => {
          if (field.type === 'checklist') return <ChecklistField key={field.id} legend={field.label} options={field.options || []} selected={values[field.id] || []} onChange={(next) => setValue(field, next)} form={fieldErrors} field={field.id} />;
          if (field.type === 'links') return <div key={field.id} className="form-field wide"><WorkspaceLinksEditor links={values[field.id] || []} onChange={(next) => setValue(field, next)} disabled={saving} legend={field.label} /></div>;
          if (field.type === 'heading') return <h3 key={field.id} className="form-section-title">{field.label}</h3>;
          if (field.type === 'checkbox') return <div key={field.id} className={`form-field ops-checkbox-field${field.wide ? ' wide' : ''}${fieldErrors.errors[field.id] ? ' has-error' : ''}`}><label className="ops-check"><input type="checkbox" checked={Boolean(values[field.id])} aria-invalid={fieldErrors.errors[field.id] ? 'true' : undefined} onChange={(event) => setValue(field, event.target.checked)} disabled={saving} /> {field.label}</label>{field.hint && <span className="field-hint">{field.hint}</span>}<FieldError form={fieldErrors} field={field.id} /></div>;
          if (field.type === 'multiselect') {
            return <MultiSelect key={field.id} className={`form-field wide ops-multiselect${field.required ? ' required' : ''}`} legend={field.label} hint={field.hint}
              options={normalizeMultiSelectOptions(optionsOf(field))}
              selected={values[field.id] || []} onChange={(next) => setValue(field, next)} disabled={saving}
              invalid={Boolean(fieldErrors.errors[field.id])} errorId={fieldErrors.errorId(field.id)}><FieldError form={fieldErrors} field={field.id} /></MultiSelect>;
          }
          if (field.type === 'multicheck') return <MultiCheckField key={field.id} legend={field.label} options={optionsOf(field)} selected={values[field.id] || []} onChange={(next) => setValue(field, next)} form={fieldErrors} field={field.id} hint={field.hint} />;
          if (field.type === 'readonly') return <label key={field.id} className={`form-field${field.wide ? ' wide' : ''}`}>{field.label}<input value={field.compute(values) || ''} readOnly aria-readonly="true" className="ops-readonly" />{field.hint && <span className="field-hint">{field.hint}</span>}</label>;
          return <FormField key={field.id} form={fieldErrors} field={field.id} label={field.label} required={field.required} className={field.wide ? 'wide' : ''}>{renderControl(field)}{field.hint && <span className="field-hint">{field.hint}</span>}</FormField>;
        })}
      </div>
      </fieldset>
      {children}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose}>{readOnly ? 'Cerrar' : 'Cancelar'}</button>{!readOnly && <button className="button button-primary" type="submit" disabled={saving}>{submitLabel}</button>}</div>
    </form>
  </ResizableDialog>;
}

function normalizeFormData(value) {
  if (Array.isArray(value)) return value.map(normalizeFormData);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalizeFormData(value[key])]));
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const clean = value.trim();
    if (!clean) return '';
    if (/^-?\d+(\.\d+)?$/.test(clean)) return Number(clean);
    return clean;
  }
  return value;
}

function sameFormData(left, right) {
  return JSON.stringify(normalizeFormData(left)) === JSON.stringify(normalizeFormData(right));
}

/**
 * Read-only detail dialog: `{ eyebrow, title, rows: [{ label, value }], onClose, children }`. Values are
 * already rendered (nodes or text); empty ones show as "—". Closes with Escape or the button.
 */
export function DetailsDialog({ eyebrow, title, rows = [], onClose, children = null }) {
  const dialogRef = useRef(null);
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  return <ResizableDialog kind="details" ref={dialogRef} className="opportunity-dialog details-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="dialog-body">
      <div className="dialog-heading"><div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2>{title}</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>×</button></div>
      <dl className="detail-list">{rows.map((row, index) => <div key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{row.value === null || row.value === undefined || row.value === '' ? '—' : row.value}</dd></div>)}</dl>
      {children}
      <div className="dialog-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cerrar</button></div>
    </div>
  </ResizableDialog>;
}

/**
 * Delete confirmation that knows what blocks the delete before offering it. `state` is
 * `{ status, links, error }` with status 'loading' (checking the links), 'ready' (nothing blocks:
 * confirm), 'blocked' (lists every link; only "Cerrar"), 'deleting' or 'error'.
 */
export function DeleteRecordDialog({ eyebrow, noun, name, state, onConfirm, onClose, onRetry }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  const { status, links = [], error = '' } = state;
  const blocked = status === 'blocked';
  return <ResizableDialog kind="delete" ref={dialogRef} className="opportunity-dialog compact-dialog delete-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (status !== 'deleting') onClose(); }}>
    <div className="dialog-body">
      <div className="dialog-heading"><div><span className="eyebrow">{eyebrow}</span><h2 id={titleId}>{blocked ? `No se puede eliminar ${noun}` : `Eliminar ${noun}`}</h2></div><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose} disabled={status === 'deleting'}>×</button></div>
      {status === 'loading' && <p role="status">Comprobando los vínculos de «{name}»…</p>}
      {status === 'error' && <p className="form-error" role="alert">{error}</p>}
      {blocked && <div role="alert">
        <p>«{name}» tiene vínculos que impiden eliminarlo:</p>
        <ul className="delete-links">{links.map((link) => <li key={link.label}>{link.text}</li>)}</ul>
        <p className="field-hint">Elimina o reasigna esos registros y vuelve a intentarlo.</p>
      </div>}
      {(status === 'ready' || status === 'deleting') && <p>¿Eliminar definitivamente {noun} «{name}»? Esta acción no se puede deshacer.</p>}
      <div className="dialog-actions">
        {blocked || status === 'error' || status === 'loading'
          ? <>{status === 'error' && onRetry && <button type="button" className="button button-secondary" onClick={onRetry}>Reintentar</button>}<button type="button" className="button button-secondary" onClick={onClose}>Cerrar</button></>
          : <><button type="button" className="button button-secondary" onClick={onClose} disabled={status === 'deleting'}>Cancelar</button><button type="button" className="button button-primary button-danger-solid" onClick={onConfirm} disabled={status === 'deleting'}>{status === 'deleting' ? 'Eliminando…' : 'Eliminar'}</button></>}
      </div>
    </div>
  </ResizableDialog>;
}

/** "de el proyecto" → "del proyecto". */
const ofNoun = (noun) => (noun.startsWith('el ') ? `del ${noun.slice(3)}` : `de ${noun}`);

/**
 * Shared create/edit/delete wiring of one resource panel. Deleting first asks the server what
 * links block it, so the dialog either lists them (no delete offered) or asks to confirm.
 * `eyebrow` labels the delete dialog (e.g. 'PEOPLE', 'PROYECTOS').
 */
export function useRecordActions(resource, { reload, onNotice, describe, noun, eyebrow }) {
  const globalNotice = useNotice();
  const notice = onNotice || globalNotice;
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const save = async (payload) => {
    try {
      if (editing?.id) await updateOperationRecord(resource, editing.id, payload);
      else await createOperationRecord(resource, payload);
      notice(editing?.id ? `Se guardaron los cambios ${ofNoun(noun)}.` : `Se creó ${noun}.`);
      reload();
    } catch (err) {
      notice(err?.message || `No se pudo guardar ${noun}.`, 'error');
      throw err;
    }
  };
  const checkLinks = async (record) => {
    setDeleting({ record, status: 'loading', links: [] });
    try {
      const result = await getOperationRecordLinks(resource, record.id);
      setDeleting({ record, status: result?.blocked ? 'blocked' : 'ready', links: result?.links || [] });
    } catch (err) {
      const message = err?.message || 'No se pudieron comprobar los vínculos del registro.';
      setDeleting({ record, status: 'error', links: [], error: message });
      notice(message, 'error');
    }
  };
  const confirmDelete = async () => {
    const { record } = deleting;
    setDeleting((current) => ({ ...current, status: 'deleting' }));
    try {
      await deleteOperationRecord(resource, record.id);
      setDeleting(null);
      notice(`Se eliminó ${noun} «${describe(record)}».`, 'destructive-success');
      reload();
    } catch (err) {
      // A link created meanwhile: show the up-to-date list instead of a generic error.
      if (err?.status === 409) {
        try {
          const result = await getOperationRecordLinks(resource, record.id);
          if (result?.blocked) {
            setDeleting({ record, status: 'blocked', links: result.links || [] });
            notice(`No se puede eliminar ${noun}: el registro tiene vínculos.`, 'error');
            return;
          }
        } catch {
          // Fall back to the server message, which already lists the links.
        }
      }
      const message = err?.message || `No se pudo eliminar ${noun}.`;
      setDeleting({ record, status: 'error', links: [], error: message });
      notice(message, 'error');
    }
  };
  const deleteDialog = deleting && <DeleteRecordDialog eyebrow={eyebrow} noun={noun} name={describe(deleting.record)} state={deleting}
    onConfirm={confirmDelete} onClose={() => setDeleting(null)} onRetry={() => checkLinks(deleting.record)} />;
  return { editing, setEditing, save, remove: checkLinks, deleteDialog };
}

/** Loads one API collection; `reload()` refetches it. 401 is reported through `onUnauthorized`. */
export function useCollection(load, { onUnauthorized } = {}) {
  const [state, setState] = useState({ records: [], loading: true, error: '' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState((current) => ({ ...current, loading: current.records.length === 0, error: '' }));
    load()
      .then((payload) => { if (!cancelled) setState({ records: payload?.records || [], loading: false, error: '' }); })
      .catch((err) => {
        if (cancelled) return;
        if (err?.status === 401) onUnauthorized?.();
        setState((current) => ({ ...current, loading: false, error: err?.message || 'No se pudieron cargar los datos.' }));
      });
    return () => { cancelled = true; };
    // `load` is a stable module function per call site; `version` triggers reloads.
  }, [version]);
  return { ...state, reload: () => setVersion((value) => value + 1) };
}

/** Text of a number for the UI (Spanish decimals), '' when empty. */
export function formatNumber(value, { suffix = '' } = {}) {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return `${number.toLocaleString('es-ES', { maximumFractionDigits: 2 })}${suffix}`;
}

/** Local date-time text of an ISO timestamp, '' when empty or invalid. */
export function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('es-ES');
}

/** Form text of a stored number (Spanish decimal comma), '' when empty. */
export function numberToInput(value) {
  if (value === null || value === undefined || value === '') return '';
  return String(value).replace('.', ',');
}
