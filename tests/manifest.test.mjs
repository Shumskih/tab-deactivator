import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const ext = path.join(root, 'extension');
const readJson = (relative) => JSON.parse(readFileSync(path.join(ext, relative), 'utf8'));

const manifest = readJson('manifest.json');
const locales = {
  en: readJson('_locales/en/messages.json'),
  ru: readJson('_locales/ru/messages.json'),
};

function listFiles(dir, extension) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, extension));
    else if (entry.name.endsWith(extension)) out.push(full);
  }
  return out;
}

test('manifest is a valid MV3 manifest with the expected minimums', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.name && manifest.description);
  assert.equal(manifest.default_locale, 'en');
  // The tab-strip context menu requires Chrome 150.
  assert.ok(Number(manifest.minimum_chrome_version) >= 150);
  assert.ok(Array.isArray(manifest.permissions));
  // This extension must never need host permissions or content scripts.
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.optional_host_permissions, undefined);
});

test('localized name and description respect Chrome limits', () => {
  for (const [locale, messages] of Object.entries(locales)) {
    assert.ok(
      messages.extName.message.length <= 75,
      `${locale} name is too long (${messages.extName.message.length})`,
    );
    assert.ok(
      messages.extDesc.message.length <= 132,
      `${locale} description is too long (${messages.extDesc.message.length})`,
    );
  }
});

test('every file referenced by the manifest exists', () => {
  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_ui.page,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...Object.keys(locales).map((locale) => `_locales/${locale}/messages.json`),
  ];
  for (const relative of referenced) {
    assert.ok(existsSync(path.join(ext, relative)), `missing ${relative}`);
  }
});

test('every locale defines every manifest message', () => {
  const used = new Set();
  const raw = readFileSync(path.join(ext, 'manifest.json'), 'utf8');
  for (const match of raw.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) used.add(match[1]);
  assert.ok(used.size > 0);
  for (const [locale, messages] of Object.entries(locales)) {
    for (const key of used) {
      assert.ok(messages[key], `${locale} is missing manifest key ${key}`);
      assert.ok(messages[key].message, `${locale}.${key} has no message`);
    }
  }
});

test('all locale files have the same keys', () => {
  assert.deepEqual(Object.keys(locales.en).sort(), Object.keys(locales.ru).sort());
});

test('every data-i18n key used in HTML exists in both locales', () => {
  const htmlFiles = ['src/popup/popup.html', 'src/options/options.html'];
  const attrRe = /data-i18n(?:-placeholder|-title)?="([^"]+)"/g;
  let total = 0;
  for (const relative of htmlFiles) {
    const html = readFileSync(path.join(ext, relative), 'utf8');
    for (const match of html.matchAll(attrRe)) {
      total += 1;
      const key = match[1];
      for (const [locale, messages] of Object.entries(locales)) {
        assert.ok(messages[key], `${relative}: ${locale} is missing ${key}`);
      }
    }
  }
  assert.ok(total > 0, 'expected data-i18n attributes in the options page');
});

test('every literal getMessage()/t() key used in JS exists in both locales', () => {
  const keyRe = /\b(?:getMessage|t)\(\s*'([A-Za-z0-9_]+)'/g;
  let checked = 0;
  for (const file of listFiles(path.join(ext, 'src'), '.js')) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(keyRe)) {
      const key = match[1];
      checked += 1;
      for (const [locale, messages] of Object.entries(locales)) {
        assert.ok(messages[key], `${path.relative(ext, file)}: ${locale} is missing ${key}`);
      }
    }
  }
  assert.ok(checked > 10, 'expected a meaningful number of i18n lookups');
});

test('placeholders used in messages are sequential', () => {
  for (const [locale, messages] of Object.entries(locales)) {
    for (const [key, value] of Object.entries(messages)) {
      const found = [...value.message.matchAll(/\$(\d)/g)].map((match) => Number(match[1]));
      const unique = [...new Set(found)].sort((a, b) => a - b);
      assert.deepEqual(unique, unique.map((_, index) => index + 1), `${locale}.${key}`);
    }
  }
});
