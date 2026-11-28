import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ext = path.resolve(import.meta.dirname, '..', 'extension');

function read(relative) {
  return readFileSync(path.join(ext, relative), 'utf8');
}

function idsIn(html) {
  return [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
}

function referencedIds(js) {
  return [...js.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]);
}

for (const page of ['popup', 'options']) {
  test(`${page}: every id used by the script exists in the HTML, exactly once`, () => {
    const html = read(`src/${page}/${page}.html`);
    const js = read(`src/${page}/${page}.js`);
    const ids = idsIn(html);
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    assert.deepEqual(duplicates, [], `duplicate ids: ${duplicates.join(', ')}`);

    const used = referencedIds(js);
    assert.ok(used.length > 0, 'expected $("...") lookups');
    for (const id of used) {
      assert.ok(ids.includes(id), `${page}.html is missing #${id}`);
    }
  });

  test(`${page}: referenced scripts and styles exist`, () => {
    const html = read(`src/${page}/${page}.html`);
    const base = path.dirname(path.join(ext, `src/${page}/${page}.html`));
    const assets = [
      ...[...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]),
      ...[...html.matchAll(/<link[^>]+href="([^"]+)"/g)].map((match) => match[1]),
    ];
    assert.ok(assets.length > 0);
    for (const asset of assets) {
      assert.ok(existsSync(path.resolve(base, asset)), `${page}: missing ${asset}`);
    }
  });
}

test('HTML contains no inline scripts (MV3 CSP)', () => {
  for (const page of ['popup', 'options']) {
    const html = read(`src/${page}/${page}.html`);
    assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false, `${page} has an inline script`);
    assert.equal(/on(click|change|load|submit)="/i.test(html), false, `${page} has inline handlers`);
  }
});
