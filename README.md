# live-relay

A small hosted relay for TikTok LIVE events. A web page connects over WebSocket, says which
TikTok handle it wants, and receives that stream's chat, gift, like, follow and share events as
JSON. It runs on Cloudflare as a Worker plus one Container. The Container keeps one upstream
TikTok connection per handle, shared by every page listening to it.

It uses [tiktok-live-connector](https://github.com/zerodytrash/TikTok-Live-Connector) and is
released under the GNU AGPL-3.0 (see `LICENSE`).

## Protocol

1. Open `wss://<your-worker>/live` from an allowed origin.
2. Send `{"type":"hello","handle":"<tiktok handle>","email":"<account email>"}` within 10 s.
3. Receive `{event, data}` messages:
   - `status`: `connecting`, `connected`, `offline`, `stream-ended`, `denied` or `error`, with a `reason` when relevant.
   - `chat`, `gift`, `like`, `follow`, `share`: TikFinity-style fields (`msgId`, `uniqueId`, `nickname`, `profilePictureUrl`, `comment`, `giftName`, `repeatCount`, `repeatEnd`, `likeCount`, ...).
   - `sign`: asks the page to fetch the signed connection details. The page fetches
     `https://tiktok.eulerstream.com/webcast/rooms/<roomId>/connect?<params>` and replies with
     `{"type":"signature","requestId", "body":"<base64 response body>", "cookie":"<x-set-tt-cookie header>"}`.
     This is skipped when the relay has its own `EULER_API_KEY`.

## Configuration

Copy `wrangler.example.toml` to `wrangler.toml` and set:

| Setting | Purpose |
|---|---|
| `ALLOWED_ORIGINS` | Comma-separated page origins allowed to connect (`http://localhost` allows any local port) |
| `CHECK_USER_URL` | Endpoint answering `?email=` with `found_and_active` for accounts allowed to connect |
| `EULER_API_KEY` (secret, optional) | Lets the relay sign by itself instead of asking pages |

## Develop and deploy

```sh
npm install
(cd container && npm install)
npm test            # unit tests, no network
npx wrangler deploy # needs Docker running and a Workers Paid plan (Containers)
```

`node container/server.mjs` runs the container app locally on port 8080 (set `CHECK_USER_URL`).
