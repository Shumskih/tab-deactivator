/**
 * Tab Deactivator — MV3 service worker.
 *
 * Strategy: call chrome.tabs.discard() on idle tabs. Chrome keeps the tab
 * (URL, title, favicon, history) and unloads the renderer; the page reloads
 * only when the user comes back. No page replacement, no host permissions,
 * no remote code.
 *
 * Timers: chrome.alarms only. An MV3 worker is killed after ~30 s idle, so
 * setTimeout is used solely as a short UI debounce and never for scheduling.
 */

import {
  DEFAULT_SETTINGS,
  checkIntervalMinutes,
  loadSettings,
  saveSettings,
} from './lib/settings.js';
import { hostnameOf, matchesWhitelist } from './lib/whitelist.js';
import { pickCandidates } from './lib/eligibility.js';
import { loadStats, recordDiscards } from './lib/stats.js';
import { queryTrackedTabs, recordActivation } from './lib/activity.js';

const ALARM = 'tab-deactivator-check';
const PAUSE_KEY = 'pausedUntil';
const SESSION_KEY = 'sessionStart';
const RETRY_KEY = 'discardRetries';
const RETRY_DELAY_MS = 5 * 60_000;
const BADGE_COLOR = '#1a73e8';
const MENU = Object.freeze({
  DISCARD_TAB: 'td-discard-tab',
  DISCARD_OTHERS: 'td-discard-others',
  TOGGLE_SITE: 'td-toggle-site',
});

let badgeTimer = null;
let passQueue = Promise.resolve();

/* ------------------------------------------------------------------ pause */

async function getPausedUntil() {
  const stored = await chrome.storage.local.get(PAUSE_KEY);
  const value = Number(stored && stored[PAUSE_KEY]);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export async function isPaused(now = Date.now()) {
  return (await getPausedUntil()) > now;
}

async function setPausedUntil(timestamp) {
  await chrome.storage.local.set({ [PAUSE_KEY]: timestamp });
}

/**
 * Timestamp of the current browser session start.
 *
 * Restored tabs can carry a lastAccessed from before the restart; measuring
 * idleness from the later of the two grants every tab one full timeout after
 * a restart instead of unloading half the window a minute after launch.
 */
async function getSessionStart() {
  try {
    const stored = await chrome.storage.session.get(SESSION_KEY);
    const value = Number(stored && stored[SESSION_KEY]);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

/* ---------------------------------------------------------------- alarms */

export async function ensureAlarm(settings, { force = false } = {}) {
  const period = checkIntervalMinutes(settings);
  const existing = await chrome.alarms.get(ALARM);
  if (existing && !force) return;
  await chrome.alarms.create(ALARM, {
    delayInMinutes: period,
    periodInMinutes: period,
  });
}

/* ------------------------------------------------------------------- run */

/**
 * Discard everything that currently qualifies.
 *
 * @param {{ignoreTimeout?: boolean, windowId?: number|null, excludeTabId?: number|null, manual?: boolean}} [options]
 */
export function runPass(options = {}) {
  passQueue = passQueue.catch(() => {}).then(() => performPass(options));
  return passQueue;
}

async function performPass(options) {
  const { ignoreTimeout = false, windowId = null, excludeTabId = null, manual = false } = options;
  const settings = await loadSettings();
  const now = Date.now();

  if (!settings.enabled && !manual) {
    return { ok: true, skipped: 'disabled', discarded: 0, attempted: 0, candidates: 0 };
  }
  if (!manual && (await isPaused(now))) {
    return { ok: true, skipped: 'paused', discarded: 0, attempted: 0, candidates: 0 };
  }

  const allTabs = await queryTrackedTabs();
  const tabs = allTabs.filter((tab) =>
    (windowId == null || tab.windowId === windowId) && tab.id !== excludeTabId);
  const notBefore = await getSessionStart();
  const stored = await chrome.storage.session.get(RETRY_KEY);
  const retries = { ...stored?.[RETRY_KEY] };
  const openIds = new Set(allTabs.map((tab) => String(tab.id)));
  for (const id of Object.keys(retries)) {
    if (!openIds.has(id)) delete retries[id];
  }
  const candidates = pickCandidates(tabs, settings, now, {
    ignoreTimeout, notBefore, limit: tabs.length,
  })
    .filter(({ tab }) => !retries[tab.id] || retries[tab.id].retryAt <= now)
    // Fresh candidates go first; failed candidates rotate by last attempt.
    .sort((a, b) => (retries[a.tab.id]?.attemptedAt || 0) - (retries[b.tab.id]?.attemptedAt || 0))
    .slice(0, settings.maxDiscardsPerRun);

  const results = [];
  for (const candidate of candidates) {
    const id = candidate.tab.id;
    try {
      const discarded = await chrome.tabs.discard(id);
      results.push({
        id,
        ok: Boolean(discarded),
        reason: discarded ? null : 'refused',
      });
    } catch (error) {
      results.push({
        id,
        ok: false,
        reason: String((error && error.message) || error),
      });
    }
  }

  for (const result of results) {
    if (result.ok) delete retries[result.id];
    else retries[result.id] = { attemptedAt: now, retryAt: now + RETRY_DELAY_MS };
  }
  await chrome.storage.session.set({ [RETRY_KEY]: retries });
  const discardedCount = results.filter((result) => result.ok).length;
  if (discardedCount > 0) await recordDiscards(discardedCount, now);
  await updateBadge();

  return {
    ok: true,
    discarded: discardedCount,
    attempted: results.length,
    candidates: candidates.length,
    refused: results.filter((result) => !result.ok).length,
    results,
  };
}

/** Discard one specific tab (context menu, popup row). */
export async function discardOne(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (!tab) return { ok: false, reason: 'missing' };
  if (tab.active) return { ok: false, reason: 'active' };
  try {
    const discarded = await chrome.tabs.discard(tabId);
    if (!discarded) return { ok: false, reason: 'refused' };
    await recordDiscards(1);
    await updateBadge();
    return { ok: true, reason: null };
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || error) };
  }
}

/* ----------------------------------------------------------------- badge */

async function computeStatus(settings) {
  const now = Date.now();
  const pausedUntil = await getPausedUntil();
  const paused = pausedUntil > now;
  const tabs = await queryTrackedTabs();
  const notBefore = await getSessionStart();
  const candidates = pickCandidates(tabs, settings, now, { limit: Infinity, notBefore });
  return { paused, pausedUntil, candidates, tabs };
}

function scheduleBadge() {
  if (badgeTimer) return;
  badgeTimer = setTimeout(() => {
    badgeTimer = null;
    updateBadge().catch(() => {});
  }, 400);
}

export async function updateBadge(settingsOverride) {
  try {
    const settings = settingsOverride || (await loadSettings());
    const { paused, candidates } = await computeStatus(settings);

    let text = '';
    if (!settings.enabled) text = 'off';
    else if (paused) text = 'II';
    else if (candidates.length > 0) {
      text = candidates.length > 99 ? '99+' : String(candidates.length);
    }

    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
    let title;
    if (!settings.enabled) title = chrome.i18n.getMessage('actionTitle');
    else if (paused) title = chrome.i18n.getMessage('badgePaused');
    else title = chrome.i18n.getMessage('badgeTitle', [String(candidates.length)]);
    await chrome.action.setTitle({ title: title || 'Tab Deactivator' });
  } catch {
    // Badge updates are cosmetic; never let them break the discard pass.
  }
}

/* ---------------------------------------------------------------- status */

export async function getStatus() {
  const settings = await loadSettings();
  const now = Date.now();
  const pausedUntil = await getPausedUntil();
  const paused = pausedUntil > now;
  const tabs = await queryTrackedTabs();
  const notBefore = await getSessionStart();
  const candidates = pickCandidates(tabs, settings, now, { limit: Infinity, notBefore });
  const alarm = await chrome.alarms.get(ALARM);
  const stats = await loadStats();

  return {
    now,
    settings,
    paused,
    pausedUntil,
    stats,
    tabCount: tabs.length,
    candidateCount: candidates.length,
    nextCheckAt: (alarm && alarm.scheduledTime) || 0,
    candidates: candidates.slice(0, 100).map((candidate) => ({
      id: candidate.tab.id,
      windowId: candidate.tab.windowId,
      title: candidate.tab.title || '',
      url: candidate.tab.url || '',
      favIconUrl: candidate.tab.favIconUrl || '',
      idleMs: candidate.idleMs,
      remainingMs: candidate.remainingMs,
    })),
  };
}

/* ---------------------------------------------------------------- menus */

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    const items = [
      { id: MENU.DISCARD_TAB, title: 'menuDiscardTab', fallback: 'Discard this tab now' },
      {
        id: MENU.DISCARD_OTHERS,
        title: 'menuDiscardOthers',
        fallback: 'Discard other tabs in this window',
      },
      {
        id: MENU.TOGGLE_SITE,
        title: 'menuToggleSite',
        fallback: 'Add or remove this site from exceptions',
      },
    ];
    for (const item of items) {
      chrome.contextMenus.create(
        {
          id: item.id,
          title: chrome.i18n.getMessage(item.title) || item.fallback,
          contexts: ['tab'],
        },
        () => void chrome.runtime.lastError,
      );
    }
  });
}

async function toggleSite(url) {
  const host = hostnameOf(url);
  if (!host) return { ok: false, reason: 'no-host' };
  const settings = await loadSettings();
  const excluded = matchesWhitelist(url, settings.whitelist);
  const whitelist = excluded
    ? settings.whitelist.filter((entry) => !matchesWhitelist(url, [entry]))
    : [...settings.whitelist, host];
  await saveSettings({ ...settings, whitelist });
  return { ok: true, excluded: !excluded };
}

async function onMenuClicked(info, tab) {
  if (!tab) return;
  if (info.menuItemId === MENU.DISCARD_TAB && tab.id != null) {
    await discardOne(tab.id);
  } else if (info.menuItemId === MENU.DISCARD_OTHERS) {
    await runPass({
      ignoreTimeout: true, manual: true, windowId: tab.windowId, excludeTabId: tab.id,
    });
  } else if (info.menuItemId === MENU.TOGGLE_SITE) {
    await toggleSite(tab.url);
    await updateBadge();
  }
}

/* --------------------------------------------------------------- messages */

async function handleMessage(message) {
  switch (message && message.type) {
    case 'status':
      return getStatus();
    case 'runNow':
      return runPass({ ignoreTimeout: false, manual: true });
    case 'discardTab':
      if (message.tabId == null) return { error: 'missing-tab-id' };
      return discardOne(message.tabId);
    case 'pause': {
      const minutes = Math.min(24 * 60, Math.max(1, Number(message.minutes) || 60));
      await setPausedUntil(Date.now() + minutes * 60_000);
      await updateBadge();
      return getStatus();
    }
    case 'resume':
      await setPausedUntil(0);
      await updateBadge();
      return getStatus();
    default:
      return { error: 'unknown-message' };
  }
}

function onMessage(message, _sender, sendResponse) {
  handleMessage(message)
    .then((response) => sendResponse(response))
    .catch((error) =>
      sendResponse({ error: String((error && error.message) || error) }),
    );
  return true;
}

/* --------------------------------------------------------------- lifecycle */

async function onInstalled(details) {
  const stored = await chrome.storage.sync.get('settings');
  if (!stored || !stored.settings) await saveSettings(DEFAULT_SETTINGS);
  const settings = await loadSettings();
  await ensureAlarm(settings);
  createMenus();
  await updateBadge(settings);

  if (details.reason === 'install') {
    try {
      await chrome.tabs.create({
        url: chrome.runtime.getURL('src/options/options.html?welcome=1'),
      });
    } catch {
      // Opening the welcome page is a nicety, not a requirement.
    }
  }
}

function onStartup() {
  chrome.storage.session
    .set({ [SESSION_KEY]: Date.now() })
    .catch(() => {});
  loadSettings()
    .then((settings) => ensureAlarm(settings))
    .catch(() => {});
  updateBadge().catch(() => {});
}

function onAlarm(alarm) {
  if (!alarm || alarm.name !== ALARM) return;
  runPass().catch(() => {});
}

function onCommand(command) {
  if (command !== 'discard-others') return;
  chrome.windows.getLastFocused({ populate: false }, (win) => {
    if (chrome.runtime.lastError) return;
    const windowId = win && win.id != null ? win.id : null;
    runPass({ ignoreTimeout: true, manual: true, windowId }).catch(() => {});
  });
}

/* ------------------------------------------------------------------- init */

export function init() {
  chrome.runtime.onInstalled.addListener((details) => {
    onInstalled(details).catch(() => {});
  });
  chrome.runtime.onStartup.addListener(onStartup);
  chrome.alarms.onAlarm.addListener(onAlarm);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    return onMenuClicked(info, tab).catch(() => {});
  });
  chrome.commands.onCommand.addListener(onCommand);

  chrome.tabs.onActivated.addListener((info) => {
    return recordActivation(info).then(scheduleBadge).catch(() => {});
  });
  chrome.tabs.onCreated.addListener(scheduleBadge);
  chrome.tabs.onRemoved.addListener(scheduleBadge);
  chrome.tabs.onUpdated.addListener(scheduleBadge);
  chrome.windows.onFocusChanged.addListener(scheduleBadge);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.settings) return;
    loadSettings()
      .then((settings) => ensureAlarm(settings, { force: true }))
      .catch(() => {});
    scheduleBadge();
  });

  loadSettings()
    .then((settings) => ensureAlarm(settings))
    .catch(() => {});
  queryTrackedTabs().catch(() => {});
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
  init();
}
