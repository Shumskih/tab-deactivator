/**
 * Small local counter of discarded tabs. Purely informational — nothing here
 * ever leaves the machine.
 */

const KEY = 'stats';

function dayKey(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function normalizeStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const asCount = (v) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  return {
    total: asCount(src.total),
    today: asCount(src.today),
    day: typeof src.day === 'string' ? src.day : '',
    lastRunAt: Number.isFinite(src.lastRunAt) ? src.lastRunAt : 0,
    lastDiscarded: asCount(src.lastDiscarded),
  };
}

export async function loadStats() {
  const stored = await chrome.storage.local.get(KEY);
  return normalizeStats(stored && stored[KEY]);
}

export async function recordDiscards(count, now = Date.now()) {
  if (!Number.isFinite(count) || count <= 0) return loadStats();
  const current = await loadStats();
  const key = dayKey(now);
  const today = current.day === key ? current.today : 0;
  const next = normalizeStats({
    ...current,
    total: current.total + count,
    today: today + count,
    day: key,
    lastRunAt: now,
    lastDiscarded: count,
  });
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}
