import { checkIntervalMinutes } from '../lib/settings.js';
import { localizeDocument, t, uiLocale } from '../lib/i18n.js';
import { formatCount, formatDuration, formatTime } from '../lib/format.js';

const $ = (id) => document.getElementById(id);
const locale = uiLocale();

let state = null;
let toastTimer = null;

localizeDocument();
document.title = t('actionTitle');

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function fallbackIcon(candidate) {
  const span = document.createElement('span');
  span.className = 'favicon-fallback';
  span.textContent = (hostOf(candidate.url) || '?').slice(0, 1).toUpperCase();
  return span;
}

function favicon(candidate) {
  const url = candidate.favIconUrl || '';
  if (!/^(https?:|data:image\/)/i.test(url)) return fallbackIcon(candidate);
  const img = document.createElement('img');
  img.src = url;
  img.alt = '';
  img.loading = 'lazy';
  img.addEventListener('error', () => img.replaceWith(fallbackIcon(candidate)), { once: true });
  return img;
}

function candidateRow(candidate) {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'row';
  row.title = candidate.title || candidate.url;

  const text = document.createElement('span');
  text.className = 'row-text';

  const title = document.createElement('span');
  title.className = 'row-title';
  title.textContent = candidate.title || hostOf(candidate.url) || candidate.url;

  const meta = document.createElement('span');
  meta.className = 'row-meta';
  meta.textContent = t('candidateIdle', [formatDuration(candidate.idleMs, locale)]);

  text.append(title, meta);
  row.append(favicon(candidate), text);

  row.addEventListener('click', async () => {
    try {
      await chrome.tabs.update(candidate.id, { active: true });
      await chrome.windows.update(candidate.windowId, { focused: true });
    } catch {
      // The tab may have closed between rendering and clicking.
    }
    window.close();
  });

  return row;
}

function renderEmpty() {
  const empty = document.createElement('div');
  empty.className = 'empty';

  const title = document.createElement('p');
  title.textContent = t('candidatesNone');

  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = t('candidatesNoneHint', [
    formatDuration(state.settings.timeoutMinutes * 60_000, locale),
  ]);

  empty.append(title, hint);
  return empty;
}

function render() {
  const settings = state.settings;
  const paused = state.paused;

  $('enabled').checked = settings.enabled;

  const dot = $('statusDot');
  dot.className = `dot ${!settings.enabled ? 'is-off' : paused ? 'is-paused' : 'is-on'}`;

  if (!settings.enabled) {
    $('statusText').textContent = t('statusOff');
    $('statusSub').textContent = '';
  } else if (paused) {
    $('statusText').textContent = t('statusPaused', [formatTime(state.pausedUntil, locale)]);
    $('statusSub').textContent = '';
  } else {
    $('statusText').textContent = t('statusOn', [
      formatDuration(settings.timeoutMinutes * 60_000, locale),
    ]);
    const next = state.nextCheckAt ? formatTime(state.nextCheckAt, locale) : t('nextChecksoon');
    $('statusSub').textContent = t('statusSub', [
      next,
      formatDuration(checkIntervalMinutes(settings) * 60_000, locale),
    ]);
  }

  $('candidatesTitle').textContent = t('candidatesTitle', [
    formatCount(state.candidateCount, locale),
  ]);

  const list = $('list');
  list.replaceChildren();

  if (state.candidates.length === 0) {
    list.append(renderEmpty());
  } else {
    for (const candidate of state.candidates.slice(0, 6)) {
      const item = document.createElement('li');
      item.append(candidateRow(candidate));
      list.append(item);
    }
    if (state.candidates.length > 6) {
      const more = document.createElement('div');
      more.className = 'more';
      more.textContent = t('moreCandidates', [
        formatCount(state.candidates.length - 6, locale),
      ]);
      list.append(more);
    }
  }

  const run = $('runNow');
  run.textContent = t('runNow');
  run.disabled = state.candidateCount === 0;

  $('pauseBtn').textContent = paused ? t('resume') : t('pause1h');
  $('total').textContent = t('totalDiscarded', [formatCount(state.stats.total, locale)]);
  $('openOptions').textContent = t('settingsLink');
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

async function refresh() {
  const next = await send({ type: 'status' });
  if (!next || next.error) {
    toast(next && next.error ? String(next.error) : 'Service worker unavailable');
    return;
  }
  state = next;
  render();
}

$('enabled').addEventListener('change', async (event) => {
  const checked = event.target.checked;
  try {
    await chrome.storage.sync.set({ settings: { ...state.settings, enabled: checked } });
  } catch {
    event.target.checked = !checked;
    return;
  }
  await refresh();
});

$('runNow').addEventListener('click', async () => {
  const button = $('runNow');
  button.disabled = true;
  button.textContent = t('runNowBusy');
  try {
    const result = await send({ type: 'runNow' });
    if (result && result.discarded > 0) {
      toast(t('toastDiscarded', [formatCount(result.discarded, locale)]));
    } else if (result && result.refused > 0) {
      toast(t('toastRefused', [formatCount(result.refused, locale)]));
    } else {
      toast(t('toastNothing'));
    }
  } finally {
    await refresh();
  }
});

$('pauseBtn').addEventListener('click', async () => {
  if (state.paused) await send({ type: 'resume' });
  else await send({ type: 'pause', minutes: 60 });
  await refresh();
});

$('openOptions').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

window.addEventListener('focus', () => {
  refresh().catch(() => {});
});

setInterval(() => {
  refresh().catch(() => {});
}, 30_000);

refresh().catch(() => toast('Service worker unavailable'));
