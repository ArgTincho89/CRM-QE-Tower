export const SESSION_INACTIVITY_MS = 5 * 60 * 1000;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'];

/** Ends an authenticated browser session after the configured period without user input. */
export function watchSessionActivity({ target = window, onExpire, onActivity, timeoutMs = SESSION_INACTIVITY_MS, activityIntervalMs = 1000, now = () => Date.now(), schedule, cancel } = {}) {
  const setTimer = schedule || ((callback, delay) => target.setTimeout(callback, delay));
  const clearTimer = cancel || ((timer) => target.clearTimeout(timer));
  let timer;
  let expired = false;
  let lastActivityNotice = Number.NEGATIVE_INFINITY;
  const reset = (notify = true) => {
    if (expired) return;
    clearTimer(timer);
    timer = setTimer(() => {
      expired = true;
      onExpire?.();
    }, timeoutMs);
    const currentTime = now();
    if (notify && currentTime - lastActivityNotice >= activityIntervalMs) {
      lastActivityNotice = currentTime;
      onActivity?.();
    }
  };
  const listeners = new Map(ACTIVITY_EVENTS.map((name) => [name, () => reset(true)]));
  listeners.forEach((handler, name) => target.addEventListener(name, handler, { passive: true }));
  reset(false);
  return () => {
    clearTimer(timer);
    listeners.forEach((handler, name) => target.removeEventListener(name, handler));
  };
}
