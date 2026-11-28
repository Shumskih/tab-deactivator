import {
  checkIntervalMinutes,
  loadSettings,
  normalizeSettings,
  saveSettings,
} from '../lib/settings.js';
import { localizeDocument, t, uiLocale } from '../lib/i18n.js';
import { formatDuration } from '../lib/format.js';

const $ = (id) => document.getElementById(id);
const locale = uiLocale();
const CHIPS = [5, 15, 30, 60, 120, 240];

localizeDocument();
document.title = t('optionsTitle');

let toastTimer = null;
let current = null;

function showToast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2600);
}

function updateChips(value) {
  for (const chip of document.querySelectorAll('.chip')) {
    chip.classList.toggle('active', Number(chip.dataset.minutes) === Number(value));
  }
}

function updateCheckEvery() {
  const timeout = normalizeSettings({ timeoutMinutes: $('timeout').value }).timeoutMinutes;
  $('checkEvery').textContent = t('checkEvery', [
    formatDuration(checkIntervalMinutes({ timeoutMinutes: timeout }) * 60_000, locale),
  ]);
  updateChips(timeout);
}

function buildChips() {
  const container = $('chips');
  for (const minutes of CHIPS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.dataset.minutes = String(minutes);
    chip.textContent = formatDuration(minutes * 60_000, locale);
    chip.addEventListener('click', () => {
      $('timeout').value = String(minutes);
      updateCheckEvery();
    });
    container.append(chip);
  }
}

function fill(settings) {
  current = settings;
  $('enabled').checked = settings.enabled;
  $('timeout').value = String(settings.timeoutMinutes);
  $('protectPinned').checked = settings.protectPinned;
  $('protectAudible').checked = settings.protectAudible;
  $('protectAutoDiscardable').checked = settings.protectAutoDiscardable;
  $('protectLocalFiles').checked = settings.protectLocalFiles;
  $('whitelist').value = settings.whitelist.join('\n');
  $('maxPerRun').value = String(settings.maxDiscardsPerRun);
  updateCheckEvery();
}

function readForm() {
  return normalizeSettings({
    enabled: $('enabled').checked,
    timeoutMinutes: $('timeout').value,
    protectPinned: $('protectPinned').checked,
    protectAudible: $('protectAudible').checked,
    protectAutoDiscardable: $('protectAutoDiscardable').checked,
    protectLocalFiles: $('protectLocalFiles').checked,
    whitelist: $('whitelist').value.split(/\r?\n/),
    maxDiscardsPerRun: $('maxPerRun').value,
  });
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const settings = readForm();
  try {
    await saveSettings(settings);
    fill(settings);
    showToast(t('savedToast'));
  } catch (error) {
    showToast(String((error && error.message) || error));
  }
});

$('reset').addEventListener('click', async () => {
  if (!window.confirm(t('resetConfirm'))) return;
  const defaults = readFormDefaults();
  await saveSettings(defaults);
  fill(defaults);
  showToast(t('savedToast'));
});

function readFormDefaults() {
  return normalizeSettings({
    ...current,
    enabled: true,
    timeoutMinutes: 30,
    protectPinned: true,
    protectAudible: true,
    protectAutoDiscardable: true,
    protectLocalFiles: true,
    maxDiscardsPerRun: 8,
    whitelist: [],
  });
}

$('timeout').addEventListener('input', updateCheckEvery);

$('openDiscards').addEventListener('click', async () => {
  try {
    await chrome.tabs.create({ url: 'chrome://discards/' });
  } catch {
    showToast('chrome://discards');
  }
});

const params = new URLSearchParams(window.location.search);
if (params.get('welcome') === '1') $('welcome').hidden = false;

$('version').textContent = t('versionLine', [chrome.runtime.getManifest().version]);

buildChips();
loadSettings()
  .then(fill)
  .catch(() => showToast('Could not load settings'));
