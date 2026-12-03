import test from 'node:test';
import assert from 'node:assert/strict';
import { installPresignRoute, validateSignature } from '../container/presign.mjs';
import { Hub } from '../container/hub.mjs';

test('signature payloads are validated', () => {
  assert.deepEqual(validateSignature({ body: 'QUJD', cookie: 'ttwid=1', roomId: '7714905' }), { body: 'QUJD', cookie: 'ttwid=1', roomId: '7714905' });
  assert.equal(validateSignature({ body: 'not base64!', cookie: 'x' }), null);
  assert.equal(validateSignature({ body: 'QUJD', cookie: '' }), null);
  assert.equal(validateSignature({ body: 'QUJD', cookie: 'x'.repeat(20000) }), null);
  assert.equal(validateSignature({ body: 'QUJD', cookie: 'x', roomId: 'abc' }).roomId, undefined);
  assert.equal(validateSignature(null), null);
});

test('hub asks pages to sign and the first valid answer wins', async () => {
  const timers = [];
  const hub = new Hub('h', () => ({}), { setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { t.cleared = true; } });
  const sent = [];
  hub.subscribers.add({ send: (m) => sent.push(m) });
  const p = hub.requestSignature({ roomId: '42', params: { client: 'x' } });
  const req = sent.find((m) => m.event === 'sign');
  assert.equal(req.data.roomId, '42');
  assert.equal(hub.provideSignature('wrong-id', { body: 'QQ==', cookie: 'c' }), false);
  assert.equal(hub.provideSignature(req.data.requestId, { body: 'QQ==', cookie: 'c' }), true);
  assert.equal(hub.provideSignature(req.data.requestId, { body: 'QQ==', cookie: 'c' }), false); // already answered
  assert.deepEqual(await p, { body: 'QQ==', cookie: 'c' });
  assert.equal(timers[0].cleared, true);
});

test('no answer from any page times out with a named error', async () => {
  let fire;
  const hub = new Hub('h', () => ({}), { setTimer: (fn) => { fire = fn; return {}; }, clearTimer: () => {} });
  const p = hub.requestSignature({ roomId: '42', params: {} });
  fire();
  await assert.rejects(p, (e) => e.name === 'PresignTimeoutError');
});

test('the installed route uses the hub for hub connections and the original route otherwise', async () => {
  const calls = [];
  const RouteConfig = { fetchSignedWebSocketFromProvider: async (a) => { calls.push('original'); return { orig: true }; } };
  const deserializeMessage = (name, buf) => ({ name, text: buf.toString() });
  const restore = installPresignRoute({ RouteConfig, deserializeMessage, LIBRARY_IDENTITY: 'ttlive-node' });
  const hub = { requestSignature: async ({ roomId, params }) => { calls.push(['hub', roomId, params]); return { body: Buffer.from('proto').toString('base64'), cookie: 'ttwid=1', roomId: '99' }; } };

  const viaHub = await RouteConfig.fetchSignedWebSocketFromProvider({ roomId: 99, cursor: 'c1', webClient: { __rccHub: hub, clientHeaders: { 'User-Agent': 'UA/1' } } });
  assert.deepEqual(viaHub, { fetchResult: { name: 'ProtoMessageFetchResult', text: 'proto' }, fetchResultCookieHeader: 'ttwid=1', fetchResultRoomId: '99' });
  assert.deepEqual(calls[0], ['hub', '99', { client: 'ttlive-node', user_agent: 'UA/1', client_enter: 'true', platform: 'web', cursor: 'c1' }]);

  const direct = await RouteConfig.fetchSignedWebSocketFromProvider({ roomId: 1, webClient: {} });
  assert.deepEqual(direct, { orig: true });
  restore();
  assert.equal(typeof RouteConfig.fetchSignedWebSocketFromProvider, 'function');
});
