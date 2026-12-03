// Browser-side signing. Euler's sign server refuses keyless requests from cloud hosts (401), but
// accepts them from the streamer's own browser. So the relay asks a subscribed page to fetch the
// signed WebSocket details from Euler and send them back, then connects to TikTok with them.

const MAX_BODY_BASE64 = 512 * 1024;
const MAX_COOKIE = 16 * 1024;

export function validateSignature(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const { body, cookie, roomId } = payload;
  if (typeof body !== 'string' || !body || body.length > MAX_BODY_BASE64 || !/^[A-Za-z0-9+/=]+$/.test(body)) return null;
  if (typeof cookie !== 'string' || !cookie || cookie.length > MAX_COOKIE) return null;
  return { body, cookie, roomId: typeof roomId === 'string' && /^\d{1,30}$/.test(roomId) ? roomId : undefined };
}

/**
 * Replace the library's signing route. Connections created with `webClient.__rccHub` set get their
 * signature from that hub's pages; any other connection uses the original route.
 */
export function installPresignRoute({ RouteConfig, deserializeMessage, LIBRARY_IDENTITY }) {
  const original = RouteConfig.fetchSignedWebSocketFromProvider;
  RouteConfig.fetchSignedWebSocketFromProvider = async (args) => {
    const hub = args?.webClient?.__rccHub;
    if (!hub) return original(args);
    const params = {
      client: LIBRARY_IDENTITY,
      user_agent: args.webClient.clientHeaders?.['User-Agent'] || '',
      client_enter: 'true',
      platform: 'web',
      ...(args.cursor ? { cursor: String(args.cursor) } : {}),
    };
    const sig = await hub.requestSignature({ roomId: String(args.roomId), params });
    return {
      fetchResult: deserializeMessage('ProtoMessageFetchResult', Buffer.from(sig.body, 'base64')),
      fetchResultCookieHeader: sig.cookie,
      fetchResultRoomId: sig.roomId,
    };
  };
  return () => { RouteConfig.fetchSignedWebSocketFromProvider = original; };
}
