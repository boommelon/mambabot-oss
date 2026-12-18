import assert from 'node:assert/strict';
import test from 'node:test';
import { LONG_PASTE_DEFAULT, LONG_PASTE_MAX, LONG_PASTE_MIN, clampLongPasteLimit } from '../public/long-paste.js';

test('the long-paste limit stays inside its range', () => {
  assert.equal(clampLongPasteLimit(undefined), LONG_PASTE_DEFAULT);
  assert.equal(clampLongPasteLimit('nope'), LONG_PASTE_DEFAULT);
  assert.equal(clampLongPasteLimit(500), LONG_PASTE_MIN);
  assert.equal(clampLongPasteLimit(9_000_000), LONG_PASTE_MAX);
  assert.equal(clampLongPasteLimit(12000.4), 12000);
});
