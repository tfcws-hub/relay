import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Hub } from '../container/hub.mjs';

// A fake upstream connection we can drive from the test.
function fakeFactory({ fail = [] } = {}) {
  const made = [];
  const factory = (handle) => {
    const e = new EventEmitter();
    const n = made.length;
    const conn = {
      handle, emitter: e, disconnected: false,
      on: (k, fn) => e.on(k, fn),
      connect: async () => { if (fail[n]) throw fail[n]; return { roomId: '1' }; },
      disconnect: async () => { conn.disconnected = true; },
    };
    made.push(conn);
    return conn;
  };
  factory.made = made;
  return factory;
}

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.cleared = true; },
    fire: async (ms) => { for (const t of timers.filter((x) => !x.cleared && x.ms === ms && !x.fired)) { t.fired = true; await t.fn(); } },
  };
}

const sub = () => { const msgs = []; return { msgs, send: (m) => msgs.push(m) }; };
const flush = () => new Promise((r) => setImmediate(r));
const chat = (id, text = 'hi') => ({ common: { msgId: id, createTime: '1796266805' }, user: { id: '1', displayId: 'sim_v' }, content: text });

test('one upstream connection fans out to every subscriber', async () => {
  const f = fakeFactory(); const t = fakeTimers();
  const hub = new Hub('sim_host', f, { setTimer: t.setTimer, clearTimer: t.clearTimer });
  const a = sub(), b = sub();
  hub.subscribe(a); hub.subscribe(b);
  await flush();
  assert.equal(f.made.length, 1);
  f.made[0].emitter.emit('chat', chat('m1'));
  for (const s of [a, b]) assert.equal(s.msgs.filter((m) => m.event === 'chat').length, 1);
  assert.ok(a.msgs.some((m) => m.event === 'status' && m.data.state === 'connected'));
});

test('duplicate message ids are delivered once', async () => {
  const f = fakeFactory(); const t = fakeTimers();
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer });
  const a = sub(); hub.subscribe(a); await flush();
  f.made[0].emitter.emit('chat', chat('m1'));
  f.made[0].emitter.emit('chat', chat('m1'));
  f.made[0].emitter.emit('chat', chat('m2'));
  assert.equal(a.msgs.filter((m) => m.event === 'chat').length, 2);
});

test('a drop reports offline and reconnects after the backoff', async () => {
  const f = fakeFactory(); const t = fakeTimers();
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer, backoffMs: [20, 40] });
  const a = sub(); hub.subscribe(a); await flush();
  f.made[0].emitter.emit('disconnected');
  assert.ok(a.msgs.some((m) => m.data?.state === 'offline'));
  await t.fire(20); await flush();
  assert.equal(f.made.length, 2);
  assert.equal(hub.state, 'connected');
});

test('events from a replaced connection are ignored', async () => {
  const f = fakeFactory(); const t = fakeTimers();
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer, backoffMs: [20] });
  const a = sub(); hub.subscribe(a); await flush();
  const old = f.made[0];
  old.emitter.emit('disconnected');
  await t.fire(20); await flush();
  old.emitter.emit('chat', chat('late'));
  assert.equal(a.msgs.filter((m) => m.event === 'chat').length, 0);
});

test('failed connects back off with growing delays', async () => {
  const offline = Object.assign(new Error('User is offline'), { name: 'UserOfflineError' });
  const f = fakeFactory({ fail: [offline, offline] }); const t = fakeTimers();
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer, backoffMs: [20, 40] });
  const a = sub(); hub.subscribe(a); await flush();
  assert.equal(hub.state, 'offline');
  await t.fire(20); await flush();
  assert.equal(t.timers.at(-1).ms, 40);
  await t.fire(40); await flush();
  assert.equal(hub.state, 'connected');
});

test('connect errors are classified by name, never by forwarding messages', async () => {
  const { classifyConnectError } = await import('../container/hub.mjs');
  class UserOfflineError extends Error {}
  class InvalidResponseCompositeError extends Error {}
  class SignatureRateLimitError extends Error {}
  assert.deepEqual(classifyConnectError(new UserOfflineError("isn't online")), ['offline', { reason: 'not_live' }]);
  assert.deepEqual(classifyConnectError(new InvalidResponseCompositeError('Failed to retrieve Room ID from all sources.')), ['offline', { reason: 'room_not_found' }]);
  assert.deepEqual(classifyConnectError(new SignatureRateLimitError('x')), ['error', { reason: 'signing_rate_limited' }]);
  assert.deepEqual(classifyConnectError(new Error('https://signed.example/?token=secret')), ['error', { reason: 'connect_failed' }]);
});

test('stream end is reported', async () => {
  const f = fakeFactory(); const t = fakeTimers();
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer });
  const a = sub(); hub.subscribe(a); await flush();
  f.made[0].emitter.emit('streamEnd');
  assert.ok(a.msgs.some((m) => m.data?.state === 'stream-ended'));
});

test('closes upstream after the idle period with no subscribers, not before', async () => {
  const f = fakeFactory(); const t = fakeTimers(); let closed = null;
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer, idleMs: 300, onClosed: (h) => { closed = h; } });
  const a = sub(); hub.subscribe(a); await flush();
  hub.unsubscribe(a);
  const b = sub(); hub.subscribe(b);           // someone came back: idle timer cancelled
  await t.fire(300);
  assert.equal(closed, null);
  hub.unsubscribe(b);
  await t.fire(300);
  assert.equal(closed, 'h');
  assert.equal(f.made[0].disconnected, true);
});

test('no reconnect once nobody is listening', async () => {
  const f = fakeFactory(); const t = fakeTimers();
  const hub = new Hub('h', f, { setTimer: t.setTimer, clearTimer: t.clearTimer, backoffMs: [20] });
  const a = sub(); hub.subscribe(a); await flush();
  hub.unsubscribe(a);
  f.made[0].emitter.emit('disconnected');
  assert.equal(t.timers.filter((x) => x.ms === 20).length, 0);
});
