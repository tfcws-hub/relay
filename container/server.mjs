// Live relay: listens to TikTok LIVE and forwards events to web pages over WebSocket.
// Protocol: page connects to /live, sends {"type":"hello","handle":"name","email":"..."} within 10 s,
// then receives {event, data} messages: status, chat, gift, like, follow, share.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createAuthChecker } from './auth.mjs';
import { Hub } from './hub.mjs';
import { installPresignRoute, validateSignature } from './presign.mjs';

const HANDLE_RE = /^[A-Za-z0-9_.]{2,24}$/;

export function normalizeHandle(raw) {
  const h = String(raw ?? '').trim().replace(/^@/, '');
  return HANDLE_RE.test(h) ? h.toLowerCase() : null;
}

export function createRelay({
  connectionFactory, isActiveSubscriber, maxHubs = 300, maxSocketsPerEmail = 5,
  helloTimeoutMs = 10_000, log = (...a) => console.log(...a), hubOptions = {},
}) {
  const hubs = new Map();     // handle -> Hub
  const perEmail = new Map(); // email -> open socket count

  function hubFor(handle) {
    let hub = hubs.get(handle);
    if (!hub) {
      hub = new Hub(handle, connectionFactory, { ...hubOptions, log, onClosed: (h) => hubs.delete(h) });
      hubs.set(handle, hub);
    }
    return hub;
  }

  function handleSocket(ws) {
    const send = (msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
    const deny = (reason) => { send({ event: 'status', data: { state: 'denied', reason } }); ws.close(4003, reason); };
    let joined = null; // { hub, sub, email }
    const helloTimer = setTimeout(() => { if (!joined) deny('no_hello'); }, helloTimeoutMs);

    ws.on('message', async (raw) => {
      if (joined) {
        // After hello, the only thing a page sends is a signature it fetched from Euler.
        let msg;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        if (msg?.type !== 'signature' || typeof msg.requestId !== 'string') return;
        const signature = validateSignature(msg);
        if (signature) joined.hub.provideSignature(msg.requestId, signature);
        return;
      }
      let msg;
      try { msg = JSON.parse(String(raw).slice(0, 2000)); } catch { return deny('bad_message'); }
      if (msg?.type !== 'hello') return deny('bad_message');
      clearTimeout(helloTimer);
      const handle = normalizeHandle(msg.handle);
      if (!handle) return deny('bad_handle');
      const auth = await isActiveSubscriber(msg.email);
      if (!auth.active) return deny(auth.reason === 'check_failed' ? 'check_failed' : 'not_subscribed');
      if (ws.readyState !== 1) return;
      const email = String(msg.email).trim().toLowerCase();
      if ((perEmail.get(email) ?? 0) >= maxSocketsPerEmail) return deny('too_many_connections');
      if (!hubs.has(handle) && hubs.size >= maxHubs) return deny('relay_full');
      perEmail.set(email, (perEmail.get(email) ?? 0) + 1);
      const hub = hubFor(handle);
      const sub = { send };
      joined = { hub, sub, email };
      hub.subscribe(sub);
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (!joined) return;
      joined.hub.unsubscribe(joined.sub);
      const n = (perEmail.get(joined.email) ?? 1) - 1;
      if (n <= 0) perEmail.delete(joined.email); else perEmail.set(joined.email, n);
    });
    ws.on('error', () => {});
  }

  return { handleSocket, hubs, stats: () => ({ hubs: hubs.size, emails: perEmail.size }) };
}

async function main() {
  const { TikTokLiveConnection, SignConfig, RouteConfig, deserializeMessage, LIBRARY_IDENTITY } = await import('tiktok-live-connector');
  installPresignRoute({ RouteConfig, deserializeMessage, LIBRARY_IDENTITY });
  const { Agent } = await import('node:https');
  // Euler signing over IPv4 only, some hosts have broken IPv6 egress.
  SignConfig.baseOptions = { ...(SignConfig.baseOptions || {}), httpsAgent: new Agent({ family: 4, keepAlive: true }) };
  const signApiKey = process.env.EULER_API_KEY || undefined;
  const connectionFactory = (handle, hub) => {
    const conn = new TikTokLiveConnection(handle, {
      processInitialData: false, enableExtendedGiftInfo: false, fetchRoomInfoOnConnect: true,
      ...(signApiKey ? { signApiKey } : {}),
    });
    // Without a key, signatures come from the streamer's page (presign.mjs). With a key, the
    // relay signs by itself.
    if (!signApiKey && hub) conn.webClient.__rccHub = hub;
    return conn;
  };
  const relay = createRelay({
    connectionFactory,
    isActiveSubscriber: createAuthChecker({
      checkUrl: process.env.CHECK_USER_URL, // required; without it every hello is refused
    }),
  });

  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, ...relay.stats() }));
    }
    res.writeHead(404); res.end();
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 600 * 1024 }); // signatures can be large
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/live')) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => relay.handleSocket(ws));
  });
  const port = Number(process.env.PORT) || 8080;
  server.listen(port, () => console.log(`live-relay container listening on ${port}`));
}

if (process.argv[1] && process.argv[1].endsWith('server.mjs')) main();
