import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRelay, normalizeHandle } from '../container/server.mjs';
import { isAllowedOrigin, parseAllowedOrigins } from '../src/origin.js';

function fakeSocket() {
  const e = new EventEmitter();
  const ws = {
    readyState: 1, sent: [], closedWith: null,
    on: (k, fn) => e.on(k, fn),
    send: (s) => ws.sent.push(JSON.parse(s)),
    close: (code, reason) => { ws.closedWith = { code, reason }; ws.readyState = 3; e.emit('close'); },
    hello: (o) => e.emit('message', Buffer.from(JSON.stringify({ type: 'hello', ...o }))),
    raw: (s) => e.emit('message', Buffer.from(s)),
    drop: () => { ws.readyState = 3; e.emit('close'); },
  };
  return ws;
}
function fakeConnFactory() {
  const made = [];
  const f = (handle) => {
    const e = new EventEmitter();
    const c = { handle, e, on: (k, fn) => e.on(k, fn), connect: async () => ({}), disconnect: async () => {} };
    made.push(c);
    return c;
  };
  f.made = made;
  return f;
}
const flush = () => new Promise((r) => setTimeout(r, 5));
const subscribers = new Set(['sim-sub@example.test']);
const isActiveSubscriber = async (email) => (subscribers.has(String(email).trim().toLowerCase())
  ? { active: true, reason: 'ok' } : { active: false, reason: 'email_not_found' });
const noTimers = { setTimer: () => ({}), clearTimer: () => {} };

test('handle normalizing', () => {
  assert.equal(normalizeHandle('@X_jsooo'), 'x_jsooo');
  assert.equal(normalizeHandle('a.b_c9'), 'a.b_c9');
  assert.equal(normalizeHandle('bad handle'), null);
  assert.equal(normalizeHandle('https://tiktok.com/@x'), null);
  assert.equal(normalizeHandle('a'), null);
});

test('subscriber hello joins the hub and receives events', async () => {
  const f = fakeConnFactory();
  const relay = createRelay({ connectionFactory: f, isActiveSubscriber, log: () => {}, hubOptions: noTimers });
  const ws = fakeSocket();
  relay.handleSocket(ws);
  ws.hello({ handle: '@Sim_Host', email: 'Sim-Sub@example.test' });
  await flush();
  assert.equal(f.made.length, 1);
  assert.equal(f.made[0].handle, 'sim_host');
  f.made[0].e.emit('chat', { common: { msgId: '1' }, user: { displayId: 'v' }, content: 'guess' });
  assert.ok(ws.sent.some((m) => m.event === 'chat' && m.data.comment === 'guess' && m.data.tikfinityUsername === 'sim_host'));
});

test('two pages for the same handle share one upstream connection', async () => {
  const f = fakeConnFactory();
  const relay = createRelay({ connectionFactory: f, isActiveSubscriber, log: () => {}, hubOptions: noTimers });
  for (let i = 0; i < 2; i++) { const ws = fakeSocket(); relay.handleSocket(ws); ws.hello({ handle: 'sim_host', email: 'sim-sub@example.test' }); }
  await flush();
  assert.equal(f.made.length, 1);
  assert.equal(relay.stats().hubs, 1);
});

test('non-subscribers, bad handles and bad messages are denied', async () => {
  const relay = createRelay({ connectionFactory: fakeConnFactory(), isActiveSubscriber, log: () => {}, hubOptions: noTimers });
  const cases = [
    [(ws) => ws.hello({ handle: 'sim_host', email: 'sim-nobody@example.test' }), 'not_subscribed'],
    [(ws) => ws.hello({ handle: 'bad handle!', email: 'sim-sub@example.test' }), 'bad_handle'],
    [(ws) => ws.raw('not json'), 'bad_message'],
    [(ws) => ws.raw(JSON.stringify({ type: 'other' })), 'bad_message'],
  ];
  for (const [act, reason] of cases) {
    const ws = fakeSocket(); relay.handleSocket(ws); act(ws); await flush();
    assert.equal(ws.closedWith?.reason, reason, reason);
    assert.ok(ws.sent.some((m) => m.data?.state === 'denied' && m.data.reason === reason));
  }
  assert.equal(relay.stats().hubs, 0);
});

test('a page that never says hello is closed', async () => {
  const relay = createRelay({ connectionFactory: fakeConnFactory(), isActiveSubscriber, helloTimeoutMs: 10, log: () => {}, hubOptions: noTimers });
  const ws = fakeSocket(); relay.handleSocket(ws);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ws.closedWith?.reason, 'no_hello');
});

test('per-email socket cap and relay-wide hub cap', async () => {
  const relay = createRelay({ connectionFactory: fakeConnFactory(), isActiveSubscriber, maxSocketsPerEmail: 2, maxHubs: 1, log: () => {}, hubOptions: noTimers });
  const open = async (handle) => { const ws = fakeSocket(); relay.handleSocket(ws); ws.hello({ handle, email: 'sim-sub@example.test' }); await flush(); return ws; };
  const a = await open('sim_host'); await open('sim_host');
  const third = await open('sim_host');
  assert.equal(third.closedWith?.reason, 'too_many_connections');
  a.drop(); await flush();
  const other = await open('sim_other');
  assert.equal(other.closedWith?.reason, 'relay_full');
});

test('origin check allows configured origins and local dev only', () => {
  const allowed = parseAllowedOrigins('https://www.example.com, https://example.com/ ,http://localhost,http://127.0.0.1');
  assert.deepEqual(allowed, ['https://www.example.com', 'https://example.com', 'http://localhost', 'http://127.0.0.1']);
  assert.equal(isAllowedOrigin('https://www.example.com', allowed), true);
  assert.equal(isAllowedOrigin('https://example.com', allowed), true);
  assert.equal(isAllowedOrigin('http://localhost:8780', allowed), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:5500', allowed), true);
  assert.equal(isAllowedOrigin('http://www.example.com', allowed), false);
  assert.equal(isAllowedOrigin('https://evil.example', allowed), false);
  assert.equal(isAllowedOrigin('https://www.example.com.evil.example', allowed), false);
  assert.equal(isAllowedOrigin('https://www.example.com/path', allowed), false);
  assert.equal(isAllowedOrigin(null, allowed), false);
  assert.equal(isAllowedOrigin('https://www.example.com', []), false); // nothing configured: nothing allowed
  assert.equal(isAllowedOrigin('https://www.example.com', parseAllowedOrigins(undefined)), false);
});
