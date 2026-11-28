/**
 * Deciding which tabs may be discarded.
 *
 * Pure functions: no chrome.* calls, so tests can run in Node.
 */

import { matchesWhitelist } from './whitelist.js';

/**
 * Schemes Chrome never benefits from discarding: internal pages, extension
 * pages, devtools and documents that are not real navigations.
 */
const ALWAYS_PROTECTED_SCHEMES = new Set([
  'chrome:',
  'chrome-extension:',
  'chrome-untrusted:',
  'chrome-search:',
  'chrome-native:',
  'devtools:',
  'edge:',
  'about:',
  'view-source:',
  'data:',
  'blob:',
  'filesystem:',
]);

export const REASONS = Object.freeze({
  ELIGIBLE: 'eligible',
  ACTIVE: 'active',
  DISCARDED: 'discarded',
  PINNED: 'pinned',
  AUDIBLE: 'audible',
  AUTO_DISCARDABLE: 'auto-discardable',
  LOADING: 'loading',
  NO_URL: 'no-url',
  SCHEME: 'scheme',
  LOCAL_FILE: 'local-file',
  WHITELIST: 'whitelist',
  YOUNG: 'young',
  SPLIT_VIEW: 'split-view',
});

/**
 * @param {chrome.tabs.Tab & {inactiveSince?: number}} tab
 * @param {object} settings normalised settings
 * @param {number} now epoch ms
 * @param {{ignoreTimeout?: boolean, notBefore?: number}} [options]
 *   notBefore: idle time is measured from the later of the inactivity start and
 *   this timestamp (used to grant a grace period after a browser restart).
 * @returns {{eligible: boolean, reason: string, idleMs: number, remainingMs: number, requiredMs: number}}
 */
export function evaluateTab(tab, settings, now = Date.now(), options = {}) {
  const requiredMs = options.ignoreTimeout ? 0 : settings.timeoutMinutes * 60_000;
  const notBefore = Number.isFinite(options.notBefore) ? options.notBefore : 0;
  const observedSince = tab?.inactiveSince;
  const fallback = tab?.lastAccessed;
  const accessed = Number.isFinite(observedSince) && observedSince > 0
    ? observedSince
    : Number.isFinite(fallback) && fallback > 0 ? fallback : now;
  const lastAccessed = Math.max(accessed, notBefore);
  const idleMs = Math.max(0, now - lastAccessed);
  const remainingMs = Math.max(0, requiredMs - idleMs);

  const result = (eligible, reason) => ({ eligible, reason, idleMs, remainingMs, requiredMs });
  const deny = (reason) => result(false, reason);

  if (!tab) return deny(REASONS.NO_URL);
  if (tab.active) return deny(REASONS.ACTIVE);
  if (tab.discarded) return deny(REASONS.DISCARDED);
  if (settings.protectPinned && tab.pinned) return deny(REASONS.PINNED);
  if (settings.protectAudible && tab.audible) return deny(REASONS.AUDIBLE);
  if (settings.protectAutoDiscardable && tab.autoDiscardable === false) {
    return deny(REASONS.AUTO_DISCARDABLE);
  }
  // A tab that is still loading may be a navigation or a download in flight.
  if (tab.status === 'loading') return deny(REASONS.LOADING);
  // Split view shows two tabs at once; blanking one half is never wanted.
  if (Number.isFinite(tab.splitViewId) && tab.splitViewId >= 0) {
    return deny(REASONS.SPLIT_VIEW);
  }

  const url = tab.url || tab.pendingUrl || '';
  if (!url) return deny(REASONS.NO_URL);

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return deny(REASONS.NO_URL);
  }

  if (ALWAYS_PROTECTED_SCHEMES.has(parsed.protocol)) return deny(REASONS.SCHEME);
  if (parsed.protocol === 'file:' && settings.protectLocalFiles) {
    return deny(REASONS.LOCAL_FILE);
  }
  if (matchesWhitelist(url, settings.whitelist)) return deny(REASONS.WHITELIST);
  if (idleMs < requiredMs) return deny(REASONS.YOUNG);

  return result(true, REASONS.ELIGIBLE);
}

/**
 * Filter and order tabs for discarding: oldest first, capped per run.
 *
 * @param {chrome.tabs.Tab[]} tabs
 * @param {object} settings
 * @param {number} now
 * @param {{ignoreTimeout?: boolean, limit?: number, notBefore?: number}} [options]
 */
export function pickCandidates(tabs, settings, now = Date.now(), options = {}) {
  const limit = Number.isFinite(options.limit) ? options.limit : settings.maxDiscardsPerRun;
  const out = [];
  for (const tab of tabs) {
    const evaluated = evaluateTab(tab, settings, now, {
      ignoreTimeout: Boolean(options.ignoreTimeout),
      notBefore: options.notBefore,
    });
    if (!evaluated.eligible) continue;
    out.push({ tab, ...evaluated });
  }
  out.sort((a, b) => b.idleMs - a.idleMs);
  return out.slice(0, limit);
}

export function countEligible(tabs, settings, now = Date.now(), options = {}) {
  return pickCandidates(tabs, settings, now, { ...options, limit: Infinity }).length;
}
