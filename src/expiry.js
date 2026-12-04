import { daysBetween, parseIsoDate } from './calendar.js';

/**
 * Countdown chips next to dates. Purely visual: tables keep sorting and exporting the raw date.
 *
 * - 'validity' profile (validity/expiry dates: "Fin de vigencia", certification renewal/expiry,
 *   "Fecha de caducidad"): shown only within EXPIRY_WARNING_DAYS or once past. Orange ('warning')
 *   from 90 days down to today ("Vence hoy"); red ('danger') once expired ("Vencido hace X días").
 * - 'nextAction' profile ("Fecha próxima acción"): always shown for a valid date. Red ('danger')
 *   when overdue ("Vencida hace X días"); orange ('warning') from today up to
 *   NEXT_ACTION_WARNING_DAYS days; gray ('neutral') from NEXT_ACTION_WARNING_DAYS + 1 days on.
 */

/** A validity date this many days away (or closer, or past) gets a chip. */
export const EXPIRY_WARNING_DAYS = 90;
/** A next action this many days away (or closer, today included) is orange; later ones are gray. */
export const NEXT_ACTION_WARNING_DAYS = 9;

export const COUNTDOWN_PROFILES = Object.freeze(['validity', 'nextAction']);

const ISO_PREFIX = /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/;

/** The calendar date (AAAA-MM-DD) of a valid ISO date or timestamp, or '' (legacy free text, blank). */
export function expiryIsoDate(value) {
  const match = ISO_PREFIX.exec(String(value ?? '').trim());
  return match && parseIsoDate(match[1]) ? match[1] : '';
}

const dayWord = (days) => (days === 1 ? 'día' : 'días');

function countdownTone(days, profile) {
  if (days < 0) return 'danger';
  if (profile === 'nextAction') return days <= NEXT_ACTION_WARNING_DAYS ? 'warning' : 'neutral';
  return 'warning';
}

/**
 * `{ days, tone, label, title }` of a date relative to `today` (both ISO, compared as local
 * calendar days), or null when there is no chip: invalid date or `today`, or (validity profile
 * only) more than 90 days left. `days` is negative when past. Labels: "Vence en X días",
 * "Vence en 1 día", "Vence hoy", and "Vencido hace X días" (validity) / "Vencida hace X días"
 * (next action, "la acción").
 */
export function expiryCountdown(date, today, profile = 'validity') {
  const target = expiryIsoDate(date);
  const base = expiryIsoDate(today);
  if (!target || !base) return null;
  const days = daysBetween(base, target);
  if (profile !== 'nextAction' && days > EXPIRY_WARNING_DAYS) return null;
  let label;
  if (days === 0) label = 'Vence hoy';
  else if (days > 0) label = `Vence en ${days} ${dayWord(days)}`;
  else label = `${profile === 'nextAction' ? 'Vencida' : 'Vencido'} hace ${-days} ${dayWord(-days)}`;
  return { days, tone: countdownTone(days, profile), label, title: `${label} (${target})` };
}
