import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sitePaused } from '../lib/site-pause';
test('pause opens only after an explicit successful false status', () => {
  assert.equal(sitePaused(false, null), false);
  for (const value of [true, null, undefined, 0, 'false', {}, []]) assert.equal(sitePaused(value, null), true);
  assert.equal(sitePaused(false, new Error('offline')), true);
});
