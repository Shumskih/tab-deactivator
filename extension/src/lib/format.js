/** Human formatting helpers. Locale comes from chrome.i18n at the call site. */

export function formatDuration(ms, locale = undefined) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) {
    return new Intl.NumberFormat(locale, {
      style: 'unit',
      unit: 'minute',
      unitDisplay: 'short',
    }).format(minutes);
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const h = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'hour',
    unitDisplay: 'short',
  }).format(hours);
  if (!rest) return h;
  const m = new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'minute',
    unitDisplay: 'short',
  }).format(rest);
  return `${h} ${m}`;
}

export function formatTime(timestamp, locale = undefined) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export function formatCount(n, locale = undefined) {
  return new Intl.NumberFormat(locale).format(n);
}
