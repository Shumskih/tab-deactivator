import assert from 'node:assert/strict';
import test from 'node:test';

import { matchesWhitelist } from '../extension/src/lib/whitelist.js';

test('empty or missing whitelist matches nothing', () => {
  assert.equal(matchesWhitelist('https://example.com/', []), false);
  assert.equal(matchesWhitelist('https://example.com/', undefined), false);
  assert.equal(matchesWhitelist('', ['example.com']), false);
});

test('plain host matches itself and its subdomains only', () => {
  assert.equal(matchesWhitelist('https://example.com/', ['example.com']), true);
  assert.equal(matchesWhitelist('https://www.example.com/a', ['example.com']), true);
  assert.equal(matchesWhitelist('https://deep.www.example.com/', ['example.com']), true);
  assert.equal(matchesWhitelist('https://notexample.com/', ['example.com']), false);
  assert.equal(matchesWhitelist('https://example.com.evil.test/', ['example.com']), false);
});

test('leading wildcard matches the apex as well', () => {
  assert.equal(matchesWhitelist('https://example.com/', ['*.example.com']), true);
  assert.equal(matchesWhitelist('https://mail.example.com/', ['*.example.com']), true);
  assert.equal(matchesWhitelist('https://other.com/', ['*.example.com']), false);
});

test('host is case-insensitive', () => {
  assert.equal(matchesWhitelist('https://Example.COM/', ['EXAMPLE.com']), true);
});

test('path glob matches host + path and the full URL', () => {
  assert.equal(matchesWhitelist('https://example.com/docs/1', ['example.com/docs*']), true);
  assert.equal(matchesWhitelist('https://example.com/blog/1', ['example.com/docs*']), false);
  assert.equal(matchesWhitelist('https://example.com/docs/1', ['https://example.com/*']), true);
});

test('matches the host part of a pattern with a port', () => {
  assert.equal(matchesWhitelist('http://localhost:3000/app', ['localhost:3000']), true);
});

test('bare * protects everything', () => {
  assert.equal(matchesWhitelist('https://anything.test/', ['*']), true);
});

test('invalid URLs do not throw', () => {
  assert.equal(matchesWhitelist('not a url', ['example.com']), false);
  assert.equal(matchesWhitelist('not a url', ['*']), true);
});
