import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sitePaused, siteStatus, siteUnavailable } from '../lib/site-pause';
import { closedNote } from '../components/site-pause';
test('pause opens only after an explicit successful false status', () => {
  assert.equal(sitePaused(false, null), false);
  for (const value of [true, null, undefined, 0, 'false', {}, []]) assert.equal(sitePaused(value, null), true);
  assert.equal(sitePaused(false, new Error('offline')), true);
});

test('school-hours status: closed with a reopening time; anything odd reads as paused, never open', () => {
  const closed = siteStatus({ paused: false, closed: true, reopensAt: '2026-11-04T22:15:00+00:00' }, null);
  assert.deepEqual(closed, { paused: false, closed: true, reopensAt: '2026-11-04T22:15:00+00:00' });
  assert.equal(siteUnavailable(closed), true);
  const open = siteStatus({ paused: false, closed: false, reopensAt: null }, null);
  assert.equal(siteUnavailable(open), false);
  for (const bad of [null, undefined, 'x', 1, [], { closed: true }]) assert.equal(siteUnavailable(siteStatus(bad, null)), true, JSON.stringify(bad));
  assert.equal(siteUnavailable(siteStatus({ paused: false, closed: false }, new Error('offline'))), true);
  assert.equal(siteStatus({ paused: false, closed: true, reopensAt: 'garbage' }, null).reopensAt, null);
  assert.match(closedNote('2026-11-04T22:15:00+00:00'), /^Back at \d{1,2}:15/);
  assert.equal(closedNote(null), 'Back after school.');
});
