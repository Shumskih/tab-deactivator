/**
 * Settings schema, normalisation and storage helpers.
 *
 * Everything here is pure except loadSettings/saveSettings, which touch
 * chrome.storage.sync. Keeping normalisation pure lets the tests exercise it
 * without a browser.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  timeoutMinutes: 30,
  protectPinned: true,
  protectAudible: true,
  protectAutoDiscardable: true,
  protectLocalFiles: true,
  maxDiscardsPerRun: 8,
  whitelist: Object.freeze([]),
});

export const TIMEOUT_MIN_MINUTES = 1;
export const TIMEOUT_MAX_MINUTES = 24 * 60;
export const MAX_DISCARDS_MIN = 1;
export const MAX_DISCARDS_MAX = 50;
const SETTINGS_QUOTA_BYTES = 8192;
const encoder = new TextEncoder();
// Reserve the largest settings envelope, so toggling a boolean in the popup
// cannot exceed the quota or silently shorten an already saved whitelist.
const WHITELIST_BYTE_BUDGET = SETTINGS_QUOTA_BYTES - settingsBytes({
  ...DEFAULT_SETTINGS,
  enabled: false,
  timeoutMinutes: TIMEOUT_MAX_MINUTES,
  protectPinned: false,
  protectAudible: false,
  protectAutoDiscardable: false,
  protectLocalFiles: false,
  maxDiscardsPerRun: MAX_DISCARDS_MAX,
}) + 2;

function settingsBytes(settings) {
  return encoder.encode('settings').byteLength + encoder.encode(JSON.stringify(settings)).byteLength;
}

function asBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function clampInt(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Trim, lowercase and de-duplicate the whitelist. Invalid entries are dropped
 * rather than rejected so a single typo never blocks saving the rest.
 */
export function normalizeWhitelist(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  let characters = 0;
  let bytes = 2; // JSON array brackets.
  for (const raw of value) {
    if (typeof raw !== 'string') continue;
    const entry = raw.trim().toLowerCase();
    if (!entry || entry.length > 300) continue;
    if (seen.has(entry)) continue;
    const nextBytes = bytes + encoder.encode(JSON.stringify(entry)).byteLength + (out.length ? 1 : 0);
    // Count UTF-8 bytes, JSON escaping and separators, plus the settings envelope.
    if (nextBytes > WHITELIST_BYTE_BUDGET) break;
    if (characters + entry.length > 6000) break;
    seen.add(entry);
    out.push(entry);
    characters += entry.length;
    bytes = nextBytes;
    if (out.length >= 500) break;
  }
  return out;
}

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: asBool(src.enabled, DEFAULT_SETTINGS.enabled),
    timeoutMinutes: clampInt(
      src.timeoutMinutes,
      TIMEOUT_MIN_MINUTES,
      TIMEOUT_MAX_MINUTES,
      DEFAULT_SETTINGS.timeoutMinutes,
    ),
    protectPinned: asBool(src.protectPinned, DEFAULT_SETTINGS.protectPinned),
    protectAudible: asBool(src.protectAudible, DEFAULT_SETTINGS.protectAudible),
    protectAutoDiscardable: asBool(
      src.protectAutoDiscardable,
      DEFAULT_SETTINGS.protectAutoDiscardable,
    ),
    protectLocalFiles: asBool(src.protectLocalFiles, DEFAULT_SETTINGS.protectLocalFiles),
    maxDiscardsPerRun: clampInt(
      src.maxDiscardsPerRun,
      MAX_DISCARDS_MIN,
      MAX_DISCARDS_MAX,
      DEFAULT_SETTINGS.maxDiscardsPerRun,
    ),
    whitelist: normalizeWhitelist(src.whitelist),
  };
}

export async function loadSettings() {
  const stored = await chrome.storage.sync.get('settings');
  return normalizeSettings(stored && stored.settings);
}

export async function saveSettings(settings) {
  const normalized = normalizeSettings(settings);
  await chrome.storage.sync.set({ settings: normalized });
  return normalized;
}

/**
 * How often the background check wakes up, in minutes.
 *
 * chrome.alarms supports sub-minute periods from Chrome 120 (30 s). We never
 * go below 30 s to stay battery-friendly, and never above 2 min so a short
 * timeout still fires reasonably close to its deadline. Alarms are best-effort:
 * Chrome may delay them, so a 30-minute timeout can fire a little late.
 */
export function checkIntervalMinutes(settings) {
  const timeout = normalizeSettings(settings).timeoutMinutes;
  return Math.max(0.5, Math.min(2, timeout / 4));
}
