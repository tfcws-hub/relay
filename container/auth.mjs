// Subscriber check against a backend endpoint (`<CHECK_USER_URL>?email=` returns plain text;
// "found_and_active" means the account may connect).
// Results are cached so a page reconnecting doesn't hit the backend every time.

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;

export function createAuthChecker({ checkUrl, ttlMs = 10 * 60_000, fetchImpl = fetch, now = Date.now } = {}) {
  const cache = new Map(); // email -> { active, at }

  return async function isActiveSubscriber(rawEmail) {
    const email = String(rawEmail ?? '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return { active: false, reason: 'invalid_email' };
    if (!checkUrl) return { active: false, reason: 'check_failed' }; // relay not configured
    const hit = cache.get(email);
    if (hit && now() - hit.at < ttlMs) return { active: hit.active, reason: hit.reason, cached: true };
    let text;
    try {
      const res = await fetchImpl(`${checkUrl}?email=${encodeURIComponent(email)}`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) return { active: false, reason: 'check_failed' }; // not cached: try again next time
      text = (await res.text()).trim();
    } catch {
      return { active: false, reason: 'check_failed' };
    }
    const active = text === 'found_and_active';
    const reason = active ? 'ok' : text || 'unknown';
    cache.set(email, { active, reason, at: now() });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return { active, reason, cached: false };
  };
}
