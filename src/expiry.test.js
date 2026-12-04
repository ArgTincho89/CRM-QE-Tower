import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPIRY_WARNING_DAYS, NEXT_ACTION_WARNING_DAYS, expiryCountdown, expiryIsoDate } from './expiry.js';
import { addDays } from './calendar.js';

const TODAY = '2026-12-04';
const at = (days, profile) => expiryCountdown(addDays(TODAY, days), TODAY, profile);
const toneAt = (days, profile) => at(days, profile)?.tone ?? null;

test('thresholds are 90 days (validity) and 9 days (next action)', () => {
  assert.equal(EXPIRY_WARNING_DAYS, 90);
  assert.equal(NEXT_ACTION_WARNING_DAYS, 9);
});

test('validity profile: orange from 90 days to today, red once expired, nothing beyond 90 days', () => {
  assert.deepEqual([-1, 0, 9, 10, 90, 91].map((days) => toneAt(days, 'validity')), ['danger', 'warning', 'warning', 'warning', 'warning', null]);
  assert.equal(toneAt(30), 'warning', 'validity is the default profile; 30 days left is still orange');
  assert.deepEqual(at(90), { days: 90, tone: 'warning', label: 'Vence en 90 días', title: 'Vence en 90 días (2027-03-04)' });
  assert.equal(at(0).label, 'Vence hoy');
  assert.equal(at(1).label, 'Vence en 1 día');
  assert.equal(at(-1).label, 'Vencido hace 1 día');
  assert.equal(at(-365).label, 'Vencido hace 365 días');
});

test('next action profile: red overdue, orange 0-9 days, gray from 10 days with no upper limit', () => {
  assert.deepEqual([-1, 0, 9, 10, 90, 91].map((days) => toneAt(days, 'nextAction')), ['danger', 'warning', 'warning', 'neutral', 'neutral', 'neutral']);
  assert.equal(toneAt(400, 'nextAction'), 'neutral');
  assert.equal(at(-1, 'nextAction').label, 'Vencida hace 1 día');
  assert.equal(at(-3, 'nextAction').label, 'Vencida hace 3 días');
  assert.equal(at(0, 'nextAction').label, 'Vence hoy');
  assert.equal(at(1, 'nextAction').label, 'Vence en 1 día');
  assert.deepEqual(at(10, 'nextAction'), { days: 10, tone: 'neutral', label: 'Vence en 10 días', title: 'Vence en 10 días (2026-12-14)' });
});

test('blank, legacy free text or impossible dates show no chip in either profile', () => {
  for (const profile of ['validity', 'nextAction']) {
    assert.equal(expiryCountdown('', TODAY, profile), null);
    assert.equal(expiryCountdown(null, TODAY, profile), null);
    assert.equal(expiryCountdown('Q3 2027', TODAY, profile), null, 'legacy free text');
    assert.equal(expiryCountdown('2026-02-30', TODAY, profile), null, 'impossible date');
    assert.equal(expiryCountdown('2026-12-10', '', profile), null, 'no today');
  }
});

test('counts local calendar days across leap days and timestamps', () => {
  assert.equal(expiryCountdown('2028-03-01', '2028-02-28').days, 2, 'leap year');
  assert.equal(expiryCountdown('2026-12-20T00:00:00.000Z', TODAY).days, 16, 'timestamp keeps its calendar date');
  assert.equal(expiryIsoDate(' 2026-12-20 '), '2026-12-20');
  assert.equal(expiryIsoDate('20/12/2026'), '');
});
