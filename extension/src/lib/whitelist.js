/**
 * Whitelist matching.
 *
 * Supported entries (case-insensitive, one per line in the UI):
 *   example.com            host and all of its subdomains
 *   *.example.com          same as above (apex included)
 *   example.com/path*      glob against host + path + query
 *   https://example.com/*  glob against the full URL
 *   *                      everything
 *
 * A bare host never matches a different registrable domain: the check is
 * `host === entry || host.endsWith('.' + entry)`, so `example.com` does not
 * match `notexample.com`.
 */

function escapeRegExpChar(ch) {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function globToRegExp(glob) {
  let pattern = '^';
  for (const ch of glob) {
    if (ch === '*') pattern += '.*';
    else if (ch === '?') pattern += '.';
    else pattern += escapeRegExpChar(ch);
  }
  return new RegExp(pattern + '$', 'i');
}

function parseUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isSuffixPattern(pattern) {
  return (
    pattern.startsWith('*.') &&
    !pattern.slice(2).includes('*') &&
    !pattern.slice(2).includes('?') &&
    !pattern.slice(2).includes('/')
  );
}

export function matchesWhitelist(url, patterns) {
  if (!url || !Array.isArray(patterns) || patterns.length === 0) return false;

  const parsed = parseUrl(url);
  const host = (parsed && parsed.hostname ? parsed.hostname : '').toLowerCase();
  const hostWithPort = (parsed && parsed.host ? parsed.host : '').toLowerCase();
  const hostPath = parsed
    ? `${parsed.host}${parsed.pathname}${parsed.search}`.toLowerCase()
    : '';

  for (const raw of patterns) {
    const pattern = String(raw || '').trim().toLowerCase();
    if (!pattern) continue;

    if (pattern === '*') return true;

    if (isSuffixPattern(pattern)) {
      const bare = pattern.slice(2);
      if (host === bare || host.endsWith(`.${bare}`)) return true;
      continue;
    }

    if (
      pattern.includes('*') ||
      pattern.includes('?') ||
      pattern.includes('/') ||
      pattern.includes('://')
    ) {
      const re = globToRegExp(pattern);
      if (re.test(url.toLowerCase())) return true;
      if (hostPath && re.test(hostPath)) return true;
      if (!pattern.includes('/') && host && re.test(host)) return true;
      continue;
    }

    if (host === pattern || host.endsWith(`.${pattern}`)) return true;
    if (hostWithPort === pattern || hostWithPort.endsWith(`.${pattern}`)) return true;
  }

  return false;
}

/** Extract a hostname suitable for adding to the whitelist, or '' if none. */
export function hostnameOf(url) {
  const parsed = parseUrl(url);
  return parsed && parsed.hostname ? parsed.hostname.toLowerCase() : '';
}
