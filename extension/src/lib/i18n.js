/** Tiny DOM localisation helper shared by the popup and the options page. */

export function t(key, substitutions) {
  const message = chrome.i18n.getMessage(key, substitutions);
  return message || key;
}

export function uiLocale() {
  return chrome.i18n.getUILanguage() || 'en';
}

export function localizeDocument(root = document) {
  document.documentElement.lang = uiLocale().split('-')[0];

  for (const el of root.querySelectorAll('[data-i18n]')) {
    const message = t(el.dataset.i18n);
    if (message) el.textContent = message;
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const message = t(el.dataset.i18nPlaceholder);
    if (message) el.setAttribute('placeholder', message);
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const message = t(el.dataset.i18nTitle);
    if (message) el.setAttribute('title', message);
  }
}
