import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkIntervalMinutes,
  normalizeSettings,
  normalizeWhitelist,
  saveSettings,
} from '../extension/src/lib/settings.js';

test('defaults are sensible', () => {
  const settings = normalizeSettings(undefined);
  assert.equal(settings.enabled, true);
  assert.equal(settings.timeoutMinutes, 30);
  assert.equal(settings.protectPinned, true);
  assert.equal(settings.protectAudible, true);
  assert.equal(settings.protectAutoDiscardable, true);
  assert.equal(settings.protectLocalFiles, true);
  assert.equal(settings.maxDiscardsPerRun, 8);
  assert.deepEqual(settings.whitelist, []);
});

test('timeout is clamped to 1..1440 minutes', () => {
  assert.equal(normalizeSettings({ timeoutMinutes: 0 }).timeoutMinutes, 1);
  assert.equal(normalizeSettings({ timeoutMinutes: -5 }).timeoutMinutes, 1);
  assert.equal(normalizeSettings({ timeoutMinutes: 99999 }).timeoutMinutes, 1440);
  assert.equal(normalizeSettings({ timeoutMinutes: '15' }).timeoutMinutes, 15);
  assert.equal(normalizeSettings({ timeoutMinutes: 'abc' }).timeoutMinutes, 30);
  assert.equal(normalizeSettings({ timeoutMinutes: 15.6 }).timeoutMinutes, 16);
});

test('maxDiscardsPerRun is clamped to 1..50', () => {
  assert.equal(normalizeSettings({ maxDiscardsPerRun: 0 }).maxDiscardsPerRun, 1);
  assert.equal(normalizeSettings({ maxDiscardsPerRun: 500 }).maxDiscardsPerRun, 50);
});

test('booleans only accept booleans', () => {
  assert.equal(normalizeSettings({ enabled: 'false' }).enabled, true);
  assert.equal(normalizeSettings({ enabled: false }).enabled, false);
});

test('whitelist is trimmed, lowercased, de-duplicated and capped', () => {
  assert.deepEqual(
    normalizeWhitelist([' Example.com ', 'example.com', '', 42, 'docs.google.com']),
    ['example.com', 'docs.google.com'],
  );
  const many = Array.from({ length: 600 }, (_, i) => `site${i}.test`);
  assert.equal(normalizeWhitelist(many).length, 500);
});

test('whitelist stays under the per-item sync quota', () => {
  const huge = Array.from({ length: 100 }, (_, i) => `${'a'.repeat(200)}${i}.test`);
  const list = normalizeWhitelist(huge);
  const total = list.reduce((sum, entry) => sum + entry.length, 0);
  assert.ok(total <= 6000, `whitelist uses ${total} characters`);
});

test('saving Unicode and escaped exceptions respects the serialized byte quota', async () => {
  let saved;
  globalThis.chrome = { storage: { sync: { set: async (values) => {
    const bytes = Buffer.byteLength('settings') + Buffer.byteLength(JSON.stringify(values.settings));
    assert.ok(bytes <= 8192, `settings use ${bytes} bytes`);
    saved = values.settings;
  } } } };

  for (const fragment of ['я'.repeat(25), '😀'.repeat(20), '"\\'.repeat(30)]) {
    const whitelist = Array.from({ length: 500 }, (_, i) => `example.com/${fragment}-${i}*`);
    const result = await saveSettings({
      enabled: false, timeoutMinutes: 1440, protectPinned: false, protectAudible: false,
      protectAutoDiscardable: false, protectLocalFiles: false, maxDiscardsPerRun: 50, whitelist,
    });
    assert.ok(saved.whitelist.length > 0);
    assert.ok(saved.whitelist.length < whitelist.length);
    assert.deepEqual(result, saved);
    assert.deepEqual(normalizeSettings(result), result);
    const defaults = normalizeSettings({ whitelist });
    // The popup writes this toggle directly, without normalizing again.
    await chrome.storage.sync.set({ settings: { ...defaults, enabled: false } });
    assert.deepEqual(defaults.whitelist, result.whitelist);
  }
});

test('check interval stays between 30 seconds and 2 minutes', () => {
  assert.equal(checkIntervalMinutes({ timeoutMinutes: 1 }), 0.5);
  assert.equal(checkIntervalMinutes({ timeoutMinutes: 30 }), 2);
  assert.equal(checkIntervalMinutes({ timeoutMinutes: 1440 }), 2);
  assert.equal(checkIntervalMinutes({ timeoutMinutes: 5 }), 1.25);
});
