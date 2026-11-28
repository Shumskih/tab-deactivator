import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeSettings } from '../extension/src/lib/settings.js';
import { evaluateTab, pickCandidates } from '../extension/src/lib/eligibility.js';

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

function settings(overrides = {}) {
  return normalizeSettings({ timeoutMinutes: 30, whitelist: [], ...overrides });
}

function tab(overrides = {}) {
  return {
    id: 1,
    windowId: 1,
    active: false,
    pinned: false,
    audible: false,
    discarded: false,
    autoDiscardable: true,
    status: 'complete',
    url: 'https://example.com/',
    title: 'Example',
    lastAccessed: NOW - 40 * MINUTE,
    ...overrides,
  };
}

test('an old background tab is eligible', () => {
  const result = evaluateTab(tab(), settings(), NOW);
  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'eligible');
  assert.equal(result.idleMs, 40 * MINUTE);
});

test('the active tab is never eligible', () => {
  assert.equal(evaluateTab(tab({ active: true }), settings(), NOW).reason, 'active');
});

test('an already discarded tab is skipped', () => {
  assert.equal(evaluateTab(tab({ discarded: true }), settings(), NOW).reason, 'discarded');
});

test('pinned tabs are protected by default and can be unprotected', () => {
  assert.equal(evaluateTab(tab({ pinned: true }), settings(), NOW).reason, 'pinned');
  assert.equal(
    evaluateTab(tab({ pinned: true }), settings({ protectPinned: false }), NOW).eligible,
    true,
  );
});

test('audible tabs are protected by default and can be unprotected', () => {
  assert.equal(evaluateTab(tab({ audible: true }), settings(), NOW).reason, 'audible');
  assert.equal(
    evaluateTab(tab({ audible: true }), settings({ protectAudible: false }), NOW).eligible,
    true,
  );
});

test('autoDiscardable=false is respected by default', () => {
  assert.equal(
    evaluateTab(tab({ autoDiscardable: false }), settings(), NOW).reason,
    'auto-discardable',
  );
  assert.equal(
    evaluateTab(
      tab({ autoDiscardable: false }),
      settings({ protectAutoDiscardable: false }),
      NOW,
    ).eligible,
    true,
  );
});

test('loading tabs are skipped', () => {
  assert.equal(evaluateTab(tab({ status: 'loading' }), settings(), NOW).reason, 'loading');
});

test('tabs in a split view are skipped', () => {
  assert.equal(evaluateTab(tab({ splitViewId: 7 }), settings(), NOW).reason, 'split-view');
  assert.equal(evaluateTab(tab({ splitViewId: -1 }), settings(), NOW).eligible, true);
  assert.equal(evaluateTab(tab({ splitViewId: undefined }), settings(), NOW).eligible, true);
});

test('internal and extension pages are skipped', () => {
  for (const url of [
    'chrome://settings/',
    'chrome-extension://abc/page.html',
    'devtools://devtools/bundled/inspector.html',
    'about:blank',
    'view-source:https://example.com/',
    'data:text/html,hi',
  ]) {
    assert.equal(evaluateTab(tab({ url }), settings(), NOW).reason, 'scheme', url);
  }
});

test('file:// tabs are protected by default', () => {
  assert.equal(evaluateTab(tab({ url: 'file:///C:/doc.pdf' }), settings(), NOW).reason, 'local-file');
  assert.equal(
    evaluateTab(tab({ url: 'file:///C:/doc.pdf' }), settings({ protectLocalFiles: false }), NOW)
      .eligible,
    true,
  );
});

test('whitelisted tabs are skipped', () => {
  const s = settings({ whitelist: ['example.com'] });
  assert.equal(evaluateTab(tab(), s, NOW).reason, 'whitelist');
});

test('the timeout boundary is inclusive', () => {
  const s = settings();
  assert.equal(evaluateTab(tab({ lastAccessed: NOW - 30 * MINUTE }), s, NOW).eligible, true);
  assert.equal(evaluateTab(tab({ lastAccessed: NOW - 29 * MINUTE }), s, NOW).eligible, false);
  assert.equal(evaluateTab(tab({ lastAccessed: NOW - 29 * MINUTE }), s, NOW).reason, 'young');
});

test('observed background time takes precedence over the last activation', () => {
  const result = evaluateTab(tab({
    lastAccessed: NOW - 46 * MINUTE,
    inactiveSince: NOW - MINUTE,
  }), settings(), NOW);
  assert.equal(result.eligible, false);
  assert.equal(result.idleMs, MINUTE);
});

test('a tab with no lastAccessed is treated as fresh', () => {
  for (const lastAccessed of [undefined, 0, null, Number.NaN]) {
    const result = evaluateTab(tab({ lastAccessed }), settings(), NOW);
    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'young');
  }
});

test('ignoreTimeout ignores age but not other protections', () => {
  const young = tab({ lastAccessed: NOW - MINUTE });
  assert.equal(evaluateTab(young, settings(), NOW, { ignoreTimeout: true }).eligible, true);

  const pinnedYoung = tab({ lastAccessed: NOW - MINUTE, pinned: true });
  assert.equal(
    evaluateTab(pinnedYoung, settings(), NOW, { ignoreTimeout: true }).eligible,
    false,
  );
});

test('notBefore shifts the idle clock forward', () => {
  const fresh = evaluateTab(tab({ lastAccessed: NOW - 45 * MINUTE }), settings(), NOW, {
    notBefore: NOW - 5 * MINUTE,
  });
  assert.equal(fresh.eligible, false);
  assert.equal(fresh.idleMs, 5 * MINUTE);
});

test('pickCandidates sorts oldest first and caps the batch', () => {
  const tabs = [
    tab({ id: 1, lastAccessed: NOW - 40 * MINUTE }),
    tab({ id: 2, lastAccessed: NOW - 90 * MINUTE }),
    tab({ id: 3, lastAccessed: NOW - 31 * MINUTE }),
    tab({ id: 4, active: true }),
  ];
  const picked = pickCandidates(tabs, settings({ maxDiscardsPerRun: 2 }), NOW);
  assert.deepEqual(
    picked.map((candidate) => candidate.tab.id),
    [2, 1],
  );
});

test('pickCandidates with limit Infinity keeps every candidate', () => {
  const tabs = Array.from({ length: 5 }, (_, i) =>
    tab({ id: i + 1, lastAccessed: NOW - (40 + i) * MINUTE }),
  );
  assert.equal(pickCandidates(tabs, settings(), NOW, { limit: Infinity }).length, 5);
});
