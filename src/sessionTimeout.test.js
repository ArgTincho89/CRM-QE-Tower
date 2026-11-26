import assert from 'node:assert/strict';
import test from 'node:test';
import { SESSION_INACTIVITY_MS, watchSessionActivity } from './sessionTimeout.js';

function fakeBrowserClock() {
  let time = 0;
  let nextId = 0;
  const timers = new Map();
  const listeners = new Map();
  const target = {
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
    emit(name) {
      listeners.get(name)?.();
    },
  };
  const schedule = (callback, delay) => {
    const id = ++nextId;
    timers.set(id, { at: time + delay, callback });
    return id;
  };
  const cancel = (id) => timers.delete(id);
  const advance = (duration) => {
    const end = time + duration;
    while (true) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      time = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
    }
    time = end;
  };
  return { target, schedule, cancel, advance, listeners, now: () => time };
}

test('client inactivity timeout resets on input and expires after five idle minutes', () => {
  const browser = fakeBrowserClock();
  let expired = 0;
  let activitySignals = 0;
  const stop = watchSessionActivity({ ...browser, now: browser.now, onActivity: () => { activitySignals += 1; }, onExpire: () => { expired += 1; } });
  assert.equal(SESSION_INACTIVITY_MS, 5 * 60 * 1000);
  assert.equal(browser.listeners.size, 5);

  browser.advance(4 * 60 * 1000);
  browser.target.emit('pointerdown');
  browser.target.emit('keydown');
  assert.equal(activitySignals, 1);
  browser.advance(4 * 60 * 1000);
  assert.equal(expired, 0);
  browser.target.emit('mousemove');
  assert.equal(activitySignals, 2);
  browser.advance(4 * 60 * 1000);
  assert.equal(expired, 0);
  browser.advance(60 * 1000);
  assert.equal(expired, 1);
  browser.target.emit('keydown');
  browser.advance(SESSION_INACTIVITY_MS);
  assert.equal(expired, 1);

  stop();
  assert.equal(browser.listeners.size, 0);
});
