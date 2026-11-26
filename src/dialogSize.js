import { defaultPreferenceStorage } from './preferences.js';

// Each dialog kind keeps its width in one browser preference, independent of the others.
export const DIALOG_WIDTH_PREFIX = 'crm.dialog.width.';
export const MIN_DIALOG_WIDTH = 360;
export const MAX_DIALOG_WIDTH = 1280;
export const DIALOG_WIDTH_STEP = 24;

/** Storage key for a dialog kind, using only lowercase letters, digits and hyphens. */
export function dialogWidthKey(kind) {
  const normalized = String(kind ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${DIALOG_WIDTH_PREFIX}${normalized || 'default'}`;
}

/** Clamp a width (number or numeric string) to the dialog limits and the current viewport. */
export function clampDialogWidth(value, { viewportWidth = Infinity, min = MIN_DIALOG_WIDTH, max = MAX_DIALOG_WIDTH } = {}) {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(numeric)) return null;
  const upper = Math.max(min, Math.min(max, viewportWidth - 24));
  const lower = Math.min(min, upper);
  return Math.round(Math.min(upper, Math.max(lower, numeric)));
}

/** Saved width of a dialog kind, or null when nothing valid is stored. */
export function loadDialogWidth(kind, { storage = defaultPreferenceStorage(), viewportWidth } = {}) {
  let saved;
  try {
    saved = storage?.getItem(dialogWidthKey(kind));
  } catch {
    return null;
  }
  if (saved === null || saved === undefined) return null;
  return clampDialogWidth(saved, { viewportWidth });
}

/** Persist a clamped width; report whether the browser accepted the write. */
export function saveDialogWidth(kind, width, { storage = defaultPreferenceStorage(), viewportWidth } = {}) {
  const clamped = clampDialogWidth(width, { viewportWidth });
  if (clamped === null || !storage) return false;
  try {
    storage.setItem(dialogWidthKey(kind), String(clamped));
    return true;
  } catch {
    return false;
  }
}

/** Forget a dialog kind so it falls back to the width defined in CSS. */
export function removeDialogWidth(kind, { storage = defaultPreferenceStorage() } = {}) {
  if (!storage) return false;
  try {
    storage.removeItem(dialogWidthKey(kind));
    return true;
  } catch {
    return false;
  }
}
