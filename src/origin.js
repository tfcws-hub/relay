// Which pages may open a relay connection. Pure, so it can be tested without the Workers runtime.
// ALLOWED_ORIGINS is a comma-separated list of exact origins, e.g. "https://example.com".
// The special entries "http://localhost" and "http://127.0.0.1" allow any port (local development).

export function parseAllowedOrigins(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function isAllowedOrigin(origin, allowed) {
  if (!origin || !Array.isArray(allowed) || allowed.length === 0) return false;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin.replace(/\/+$/, '')) return false; // reject paths, credentials, etc.
  for (const entry of allowed) {
    let a;
    try { a = new URL(entry); } catch { continue; }
    const localAnyPort = a.protocol === 'http:' && (a.hostname === 'localhost' || a.hostname === '127.0.0.1') && !a.port;
    if (localAnyPort && url.protocol === 'http:' && url.hostname === a.hostname) return true;
    if (url.origin === a.origin) return true;
  }
  return false;
}
