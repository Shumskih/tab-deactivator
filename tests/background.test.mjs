import assert from 'node:assert/strict';
import test from 'node:test';

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

// Import the worker before installing any mock: its top-level guard must not
// register listeners outside a real extension context.
const worker = await import('../extension/src/background.js');

function event() {
  const listeners = [];
  return {
    addListener: (listener) => listeners.push(listener),
    emit: (...args) => Promise.all(listeners.map((listener) => listener(...args))),
  };
}

function makeChrome({
  tabs = [],
  settings = {},
  pausedUntil = 0,
  sessionStart = 0,
  alarm = undefined,
  activity = undefined,
} = {}) {
  const syncStore = { settings: { timeoutMinutes: 30, whitelist: [], ...settings } };
  const localStore = { pausedUntil };
  const sessionStore = sessionStart ? { sessionStart } : {};
  // Existing tests describe tabs with an already observed background age.
  if (activity !== null) {
    sessionStore.tabActivity = activity || {
      activeByWindow: Object.fromEntries(tabs.filter((tab) => tab.active)
        .map((tab) => [tab.windowId, tab.id])),
      inactiveSince: Object.fromEntries(tabs.map((tab) => [tab.id, tab.lastAccessed])),
    };
  }
  const discarded = [];
  const attempted = [];
  const createdAlarms = [];
  let lastBadge = '';

  const chromeMock = {
    storage: {
      sync: {
        get: async (key) => ({ [key]: syncStore[key] }),
        set: async (values) => Object.assign(syncStore, values),
      },
      local: {
        get: async (key) => ({ [key]: localStore[key] }),
        set: async (values) => Object.assign(localStore, values),
      },
      session: {
        get: async (key) => ({ [key]: sessionStore[key] }),
        set: async (values) => Object.assign(sessionStore, values),
      },
      onChanged: event(),
    },
    alarms: {
      onAlarm: event(),
      get: async () => alarm,
      create: async (name, info) => {
        createdAlarms.push({ name, info });
      },
    },
    tabs: {
      onActivated: event(),
      onCreated: event(),
      onRemoved: event(),
      onUpdated: event(),
      query: async () => tabs.map((tab) => ({ ...tab })),
      get: async (id) => tabs.find((tab) => tab.id === id),
      discard: async (id) => {
        attempted.push(id);
        const tab = tabs.find((candidate) => candidate.id === id);
        if (tab?.discardError) throw new Error('Cannot discard tab');
        if (!tab || tab.active || tab.discarded || tab.refuseDiscard) return undefined;
        tab.discarded = true;
        discarded.push(id);
        return { ...tab };
      },
    },
    runtime: { onInstalled: event(), onStartup: event(), onMessage: event() },
    contextMenus: { onClicked: event() },
    commands: { onCommand: event() },
    windows: { onFocusChanged: event() },
    action: {
      setBadgeText: async ({ text }) => {
        lastBadge = text;
      },
      setBadgeBackgroundColor: async () => {},
      setTitle: async () => {},
    },
    i18n: {
      getMessage: (key, substitutions) =>
        substitutions ? `${key}:${substitutions.join(',')}` : key,
    },
  };

  globalThis.chrome = chromeMock;
  return {
    chromeMock,
    syncStore,
    localStore,
    sessionStore,
    discarded,
    attempted,
    createdAlarms,
    getBadge: () => lastBadge,
  };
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

async function withNow(fn, now = NOW) {
  const original = Date.now;
  Date.now = () => now;
  try {
    return await fn();
  } finally {
    Date.now = original;
  }
}

test('runPass discards only the eligible tabs and records stats', async () => {
  const env = makeChrome({
    tabs: [
      tab({ id: 1, active: true, lastAccessed: NOW - 120 * MINUTE }),
      tab({ id: 2, lastAccessed: NOW - 45 * MINUTE }),
      tab({ id: 3, lastAccessed: NOW - 5 * MINUTE }),
      tab({ id: 4, lastAccessed: NOW - 45 * MINUTE, audible: true }),
      tab({ id: 5, lastAccessed: NOW - 45 * MINUTE, pinned: true }),
    ],
  });

  const result = await withNow(() => worker.runPass());

  assert.equal(result.ok, true);
  assert.equal(result.discarded, 1);
  assert.deepEqual(env.discarded, [2]);
  assert.equal(env.localStore.stats.total, 1);
  assert.equal(env.localStore.stats.today, 1);
});

test('runPass does nothing while auto-discard is disabled', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 2 })],
    settings: { enabled: false },
  });

  const result = await withNow(() => worker.runPass());

  assert.equal(result.skipped, 'disabled');
  assert.deepEqual(env.discarded, []);
});

test('a manual run still works when auto-discard is disabled', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 2 })],
    settings: { enabled: false },
  });

  const result = await withNow(() => worker.runPass({ manual: true }));

  assert.equal(result.discarded, 1);
  assert.deepEqual(env.discarded, [2]);
});

test('runPass is skipped while paused, but a manual run is not', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 2 })],
    pausedUntil: NOW + 10 * MINUTE,
  });

  const paused = await withNow(() => worker.runPass());
  assert.equal(paused.skipped, 'paused');
  assert.deepEqual(env.discarded, []);

  const manual = await withNow(() => worker.runPass({ manual: true }));
  assert.equal(manual.discarded, 1);
});

test('maxDiscardsPerRun limits one pass to the oldest tabs', async () => {
  const env = makeChrome({
    tabs: [
      tab({ id: 1, lastAccessed: NOW - 40 * MINUTE }),
      tab({ id: 2, lastAccessed: NOW - 90 * MINUTE }),
      tab({ id: 3, lastAccessed: NOW - 60 * MINUTE }),
    ],
    settings: { maxDiscardsPerRun: 2 },
  });

  const result = await withNow(() => worker.runPass());

  assert.equal(result.discarded, 2);
  assert.deepEqual(env.discarded, [2, 3]);
});

test('the default batch stays at eight attempts and drains a large backlog over passes', async () => {
  const env = makeChrome({ tabs: Array.from({ length: 20 }, (_, i) => tab({ id: i + 1 })) });

  for (const expected of [8, 8, 4]) {
    const result = await withNow(() => worker.runPass());
    assert.equal(result.discarded, expected);
    assert.equal(result.attempted, expected);
  }
  assert.equal(env.discarded.length, 20);
});

test('refused tabs do not block the next batch, including after a worker restart', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 1, lastAccessed: NOW - 90 * MINUTE, refuseDiscard: true }),
      tab({ id: 2, lastAccessed: NOW - 80 * MINUTE, discardError: true }), tab({ id: 3 })],
    settings: { maxDiscardsPerRun: 2 },
  });

  const first = await withNow(() => worker.runPass());
  assert.equal(first.attempted, 2);
  assert.equal(first.refused, 2);
  const restartedWorker = await import('../extension/src/background.js?retry-restart');
  const next = await withNow(() => restartedWorker.runPass(), NOW + 2 * MINUTE);
  assert.equal(next.discarded, 1);
  assert.deepEqual(env.attempted, [1, 2, 3]);
});

test('expired retries rotate behind candidates that have never been attempted', async () => {
  const env = makeChrome({
    tabs: Array.from({ length: 5 }, (_, i) => tab({
      id: i + 1, lastAccessed: NOW - (90 - i) * MINUTE, refuseDiscard: i < 4,
    })),
    settings: { maxDiscardsPerRun: 2 },
  });

  await withNow(() => worker.runPass());
  await withNow(() => worker.runPass(), NOW + 6 * MINUTE);
  const third = await withNow(() => worker.runPass(), NOW + 12 * MINUTE);
  assert.equal(third.discarded, 1);
  assert.deepEqual(env.attempted, [1, 2, 3, 4, 5, 1]);
});

test('a previously refused tab can be discarded after the retry delay', async () => {
  const tabs = [tab({ id: 2, refuseDiscard: true })];
  const env = makeChrome({ tabs });
  await withNow(() => worker.runPass());
  tabs[0].refuseDiscard = false;
  const early = await withNow(() => worker.runPass(), NOW + 2 * MINUTE);
  assert.equal(early.attempted, 0);
  const retried = await withNow(() => worker.runPass(), NOW + 5 * MINUTE);
  assert.equal(retried.discarded, 1);
  assert.deepEqual(env.discarded, [2]);
  assert.deepEqual(env.sessionStore.discardRetries, {});
});

test('the other-tabs context menu preserves the clicked background tab and other windows', async () => {
  const tabs = [tab({ id: 1, active: true }), tab({ id: 2 }), tab({ id: 3 }),
    tab({ id: 4, windowId: 2 })];
  const env = makeChrome({ tabs, activity: null });
  // Manual commands also work before any activity history exists.
  worker.init();
  await withNow(() => env.chromeMock.contextMenus.onClicked.emit(
    { menuItemId: 'td-discard-others' }, tabs[1],
  ));
  assert.deepEqual(env.discarded, [3]);
});

test('long foreground use does not consume the background timeout, even across worker restarts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabs = [tab({ id: 1, active: true, lastAccessed: NOW - 45 * MINUTE }),
    tab({ id: 2 })];
  const env = makeChrome({ tabs, activity: null });
  worker.init();
  await withNow(() => worker.getStatus());
  tabs[0].active = false;
  tabs[1].active = true;
  tabs[1].lastAccessed = NOW;
  await withNow(() => env.chromeMock.tabs.onActivated.emit({ tabId: 2, windowId: 1 }));

  const restartedWorker = await import('../extension/src/background.js?activity-restart');
  const early = await withNow(() => restartedWorker.runPass(), NOW + MINUTE);
  assert.equal(early.discarded, 0);
  const status = await withNow(() => restartedWorker.getStatus(), NOW + 30 * MINUTE);
  assert.equal(status.candidates[0].idleMs, 30 * MINUTE);
  const due = await withNow(() => restartedWorker.runPass(), NOW + 30 * MINUTE);
  assert.equal(due.discarded, 1);
  assert.deepEqual(env.discarded, [1]);
});

test('activation tracking keeps windows independent and prunes closed tabs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tabs = [tab({ id: 1, active: true }), tab({ id: 2 }),
    tab({ id: 3, windowId: 2, active: true }), tab({ id: 4, windowId: 2 })];
  const env = makeChrome({ tabs, activity: null });
  worker.init();
  await withNow(() => worker.getStatus());

  tabs[2].active = false;
  tabs[3].active = true;
  await withNow(() => env.chromeMock.tabs.onActivated.emit({ tabId: 4, windowId: 2 }));
  tabs[0].active = false;
  tabs[1].active = true;
  await withNow(() => env.chromeMock.tabs.onActivated.emit({ tabId: 2, windowId: 1 }), NOW + MINUTE);
  await withNow(() => worker.getStatus(), NOW + 2 * MINUTE);
  assert.equal(env.sessionStore.tabActivity.inactiveSince[3], NOW);
  assert.equal(env.sessionStore.tabActivity.inactiveSince[1], NOW + MINUTE);

  tabs.splice(2, 1);
  await withNow(() => worker.getStatus(), NOW + 3 * MINUTE);
  assert.equal(env.sessionStore.tabActivity.inactiveSince[3], undefined);
});

test('a new browser session grants a full timeout despite old lastAccessed values', async () => {
  const env = makeChrome({ tabs: [tab({ id: 1, lastAccessed: NOW - 90 * MINUTE })], activity: null });
  const fresh = await withNow(() => worker.runPass());
  assert.equal(fresh.discarded, 0);
  assert.equal((await withNow(() => worker.runPass(), NOW + 29 * MINUTE)).discarded, 0);
  assert.equal((await withNow(() => worker.runPass(), NOW + 30 * MINUTE)).discarded, 1);
  assert.deepEqual(env.discarded, [1]);
});

test('a refused discard is reported and is not counted', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 2, refuseDiscard: true })],
  });

  const result = await withNow(() => worker.runPass());

  assert.equal(result.discarded, 0);
  assert.equal(result.refused, 1);
  assert.deepEqual(env.discarded, []);
  assert.equal(env.localStore.stats, undefined);
});

test('discardOne refuses the active tab and accepts a background tab', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 1, active: true }), tab({ id: 2 })],
  });

  const active = await withNow(() => worker.discardOne(1));
  assert.equal(active.ok, false);
  assert.equal(active.reason, 'active');

  const background = await withNow(() => worker.discardOne(2));
  assert.equal(background.ok, true);
  assert.deepEqual(env.discarded, [2]);
});

test('getStatus reports candidates and counts', async () => {
  makeChrome({
    tabs: [
      tab({ id: 1, active: true }),
      tab({ id: 2, lastAccessed: NOW - 45 * MINUTE }),
      tab({ id: 3, lastAccessed: NOW - 10 * MINUTE }),
    ],
  });

  const status = await withNow(() => worker.getStatus());

  assert.equal(status.tabCount, 3);
  assert.equal(status.candidateCount, 1);
  assert.equal(status.candidates[0].id, 2);
  assert.equal(status.candidates[0].idleMs, 45 * MINUTE);
  assert.equal(status.paused, false);
});

test('a browser restart grants every tab a fresh grace period', async () => {
  const env = makeChrome({
    tabs: [tab({ id: 2, lastAccessed: NOW - 45 * MINUTE })],
    sessionStart: NOW - 5 * MINUTE,
  });

  const result = await withNow(() => worker.runPass());

  assert.equal(result.discarded, 0);
  assert.deepEqual(env.discarded, []);
});

test('ensureAlarm uses the derived interval and does not recreate an equal alarm', async () => {
  const env = makeChrome({ settings: { timeoutMinutes: 30 } });

  await worker.ensureAlarm({ timeoutMinutes: 30 });
  assert.equal(env.createdAlarms.length, 1);
  assert.equal(env.createdAlarms[0].info.periodInMinutes, 2);
  assert.equal(env.createdAlarms[0].name, 'tab-deactivator-check');
});

test('ensureAlarm keeps an existing alarm unless a settings change forces an update', async () => {
  const env = makeChrome({
    alarm: { name: 'tab-deactivator-check', periodInMinutes: 2, scheduledTime: NOW },
  });

  await worker.ensureAlarm({ timeoutMinutes: 30 });
  assert.equal(env.createdAlarms.length, 0);

  await worker.ensureAlarm({ timeoutMinutes: 5 }, { force: true });
  assert.equal(env.createdAlarms.length, 1);
  assert.equal(env.createdAlarms[0].info.periodInMinutes, 1.25);
});
