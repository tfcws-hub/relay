// One Hub per TikTok handle: a single upstream connection shared by every page that is
// listening to that handle. Reconnects while anyone listens; shuts down when idle.
import { RELAY_EVENTS, mapEvent } from './mapEvents.mjs';

// The library throws UserOfflineError when the handle isn't live, and
// InvalidResponseCompositeError ("Failed to retrieve Room ID") when TikTok has no room for it,
// which also covers handles that don't exist. Messages can contain signed URLs, so only names are used.
export function classifyConnectError(e) {
  const names = `${e?.constructor?.name ?? ''} ${e?.name ?? ''}`;
  if (/UserOfflineError/.test(names)) return ['offline', { reason: 'not_live' }];
  if (/InvalidResponseCompositeError/.test(names) || /Room ID/i.test(String(e?.message ?? ''))) {
    return ['offline', { reason: 'room_not_found' }];
  }
  if (/SignatureRateLimitError/.test(names)) return ['error', { reason: 'signing_rate_limited' }];
  if (/PresignTimeoutError/.test(names)) return ['error', { reason: 'no_signature_from_page' }];
  return ['error', { reason: 'connect_failed' }];
}

export class Hub {
  /**
   * @param {string} handle without "@"
   * @param {(handle: string) => {on: Function, connect: () => Promise<any>, disconnect: () => Promise<void>}} connectionFactory
   */
  constructor(handle, connectionFactory, {
    idleMs = 5 * 60_000, backoffMs = [20_000, 40_000, 80_000, 160_000],
    setTimer = setTimeout, clearTimer = clearTimeout, log = () => {}, onClosed = () => {},
  } = {}) {
    this.handle = handle;
    this.factory = connectionFactory;
    this.opts = { idleMs, backoffMs, setTimer, clearTimer, log, onClosed };
    this.subscribers = new Set();
    this.state = 'idle';
    this.conn = null;
    this.attempt = 0;
    this.retryTimer = null;
    this.idleTimer = null;
    this.closed = false;
    this.seen = new Set();
    this.seenOrder = [];
    this.pendingSignatures = new Map(); // requestId -> { resolve, reject, timer }
    this.signTimeoutMs = 20_000;
  }

  subscribe(sub) {
    this.subscribers.add(sub);
    if (this.idleTimer) { this.opts.clearTimer(this.idleTimer); this.idleTimer = null; }
    sub.send({ event: 'status', data: { state: this.state === 'idle' ? 'connecting' : this.state, handle: this.handle, ...(this.lastExtra || {}) } });
    if (!this.conn && !this.retryTimer) this.open();
  }

  unsubscribe(sub) {
    this.subscribers.delete(sub);
    if (this.subscribers.size === 0 && !this.idleTimer) {
      this.idleTimer = this.opts.setTimer(() => this.close(), this.opts.idleMs);
    }
  }

  broadcast(msg) {
    for (const sub of this.subscribers) {
      try { sub.send(msg); } catch { /* a dead socket is cleaned up by its close handler */ }
    }
  }

  setState(state, extra = {}) {
    this.state = state;
    this.lastExtra = extra;
    this.broadcast({ event: 'status', data: { state, handle: this.handle, ...extra } });
  }

  remember(msgId) {
    if (!msgId) return true;
    if (this.seen.has(msgId)) return false;
    this.seen.add(msgId);
    this.seenOrder.push(msgId);
    if (this.seenOrder.length > 5000) this.seen.delete(this.seenOrder.shift());
    return true;
  }

  async open() {
    if (this.closed) return;
    this.retryTimer = null;
    this.setState('connecting');
    const conn = this.factory(this.handle, this);
    this.conn = conn;
    for (const kind of RELAY_EVENTS) {
      conn.on(kind, (payload) => {
        if (this.conn !== conn) return;
        const msg = mapEvent(kind, payload, { host: this.handle });
        if (msg && this.remember(msg.data.msgId ? `${kind}:${msg.data.msgId}` : '')) this.broadcast(msg);
      });
    }
    conn.on('disconnected', () => { if (this.conn === conn) this.dropped('offline'); });
    conn.on('streamEnd', () => { if (this.conn === conn) this.dropped('stream-ended'); });
    conn.on('error', () => {}); // upstream errors can carry signed URLs; never forward or log them
    try {
      await conn.connect();
      if (this.conn !== conn || this.closed) { await conn.disconnect().catch(() => {}); return; }
      this.attempt = 0;
      this.setState('connected');
      this.opts.log('hub.connected', this.handle);
    } catch (e) {
      if (this.conn !== conn) return;
      const [state, extra] = classifyConnectError(e);
      // Class names only: error messages can carry signed URLs or keys.
      const errorType = String(e?.constructor?.name || e?.name || 'Error').slice(0, 60);
      // Safe extra detail: the library's enumerated reason ("Connect Error", "Sign Error",
      // "Empty Cookies"), an HTTP status, or a network error code. Never the raw message.
      const signReason = typeof e?.reason === 'string' ? e.reason.slice(0, 40) : undefined;
      const msg = String(e?.message ?? '');
      const status = msg.match(/status (\d{3})/)?.[1];
      const netCode = msg.match(/\b(E[A-Z]{3,20})\b/)?.[1];
      this.opts.log('hub.connect_failed', this.handle, errorType, extra.reason, signReason ?? '', status ?? '', netCode ?? '');
      this.dropped(state, { ...extra, errorType, ...(signReason ? { signReason } : {}), ...(status ? { status } : {}), ...(netCode ? { netCode } : {}) });
    }
  }

  dropped(state, extra = {}) {
    const conn = this.conn;
    this.conn = null;
    conn?.disconnect?.().catch?.(() => {});
    this.setState(state, extra);
    if (this.closed || this.subscribers.size === 0) return;
    const delays = this.opts.backoffMs;
    const delay = delays[Math.min(this.attempt, delays.length - 1)];
    this.attempt++;
    this.retryTimer = this.opts.setTimer(() => this.open(), delay);
  }

  // Ask the subscribed pages to fetch a signature from Euler (see presign.mjs). The first valid
  // answer wins; no answer within signTimeoutMs fails this connect attempt (it is retried).
  requestSignature({ roomId, params }) {
    const requestId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve, reject) => {
      const timer = this.opts.setTimer(() => {
        this.pendingSignatures.delete(requestId);
        reject(Object.assign(new Error('No signature from page'), { name: 'PresignTimeoutError' }));
      }, this.signTimeoutMs);
      this.pendingSignatures.set(requestId, { resolve, reject, timer });
      this.broadcast({ event: 'sign', data: { requestId, roomId, params } });
    });
  }

  provideSignature(requestId, signature) {
    const pending = this.pendingSignatures.get(requestId);
    if (!pending || !signature) return false;
    this.pendingSignatures.delete(requestId);
    this.opts.clearTimer(pending.timer);
    pending.resolve(signature);
    return true;
  }

  async close() {
    for (const [id, p] of this.pendingSignatures) { this.opts.clearTimer(p.timer); p.reject(new Error('Hub closed')); this.pendingSignatures.delete(id); }
    this.closed = true;
    if (this.retryTimer) this.opts.clearTimer(this.retryTimer);
    if (this.idleTimer) this.opts.clearTimer(this.idleTimer);
    const conn = this.conn;
    this.conn = null;
    this.state = 'idle';
    this.opts.log('hub.closed', this.handle);
    this.opts.onClosed(this.handle);
    if (conn) await conn.disconnect().catch(() => {});
  }
}
