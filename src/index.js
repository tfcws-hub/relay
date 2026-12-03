// Live relay Worker: checks the page's origin and hands the WebSocket to the container, which holds
// the TikTok LIVE connections. Subscriber checks happen in the container (hello message).
// Configuration (wrangler vars): ALLOWED_ORIGINS, CHECK_USER_URL; optional secret EULER_API_KEY.
import { Container, getContainer } from '@cloudflare/containers';
import { isAllowedOrigin, parseAllowedOrigins } from './origin.js';

export class RelayContainer extends Container {
  defaultPort = 8080;
  sleepAfter = '15m';
  enableInternet = true; // needs TikTok, the signing service and the subscriber-check endpoint

  constructor(ctx, env) {
    super(ctx, env);
    this.envVars = {
      CHECK_USER_URL: env.CHECK_USER_URL || '',
      ...(env.EULER_API_KEY ? { EULER_API_KEY: env.EULER_API_KEY } : {}),
    };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname === '/live') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected a WebSocket upgrade', { status: 426 });
      }
      if (!isAllowedOrigin(request.headers.get('Origin'), parseAllowedOrigins(env.ALLOWED_ORIGINS))) {
        return new Response('Origin not allowed', { status: 403 });
      }
      // One container holds every hub, so all pages for a handle share one TikTok connection.
      return getContainer(env.RELAY, 'main').fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};
