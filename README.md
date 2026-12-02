# X2GIF — Static Edition

A fully static, zero-server version of X2GIF: paste a public X (Twitter) post
link, preview its animated GIF, download the MP4 for Instagram, or convert it
to a real looping GIF — all inside the visitor's browser.

**Files:** `index.html` + `app.js` + `style.css`. No build step, no framework,
no npm, no backend, no database, no API keys.

## Architecture

```
Browser
  ├─ 1. Resolve:  GET https://api.fxtwitter.com/{user}/status/{postId}
  │               fallback → https://api.vxtwitter.com/{user}/status/{postId}
  │               (both return JSON with a direct video.twimg.com MP4 URL
  │                and send Access-Control-Allow-Origin: *, so plain
  │                browser fetch works — no proxy, no server)
  ├─ 2. Preview:  <video autoplay loop muted playsinline> on the MP4 URL
  ├─ 3. MP4:      fetch the MP4 as a Blob (video.twimg.com is CORS-open too)
  │               and trigger a download named x2gif-{postId}.mp4
  └─ 4. GIF:      ffmpeg.wasm, lazy-loaded from CDN only when the GIF button
                  is clicked — @ffmpeg/ffmpeg@0.12.15 + single-threaded
                  @ffmpeg/core@0.12.10 via toBlobURL. Single-thread core is
                  deliberate: it does NOT need COOP/COEP headers, so it runs
                  on any plain static host.
                  Recipe mirrors the original server exactly: two-pass
                  palette (palettegen=stats_mode=diff,
                  paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle),
                  fps=15, scale min(480,iw) lanczos, -loop 0; if the result
                  is over 10 MB it retries at fps12/360, then fps10/280.
```

URL validation mirrors the original server code
(`../code/x2gif/packages/shared/src/url.ts`): only `x.com` / `twitter.com`
hosts, only `/{user}/status/{id}` (plus `/statuses/` and `/i/status/` forms),
no credentials, no custom ports.

Source limit mirrors the server too: sources over 30 MB are rejected.

## Why no server (free forever)

The original code in `../code` needs a Docker host running native FFmpeg
plus a paid X API v2 key ($0.005 per post read) — that means rent, a payment
card, and upkeep forever. This version has none of that:

- **Hosting:** any free static tier, forever. Bandwidth is the host's free
  tier; the heavy files (X's MP4s, the ffmpeg.wasm engine) are served by
  X's CDN and unpkg, not by the host.
- **Conversion cost:** $0 — the visitor's phone/PC does the FFmpeg work.
- **No keys, no accounts, no database** — nothing to fund, nothing to leak,
  nothing to maintain.

## Deploy (2 minutes, any of these)

- **Cloudflare Pages:** create a project → upload/drag this folder
  (`index.html`, `app.js`, `style.css`, `README.md`) as the output.
- **Vercel:** `vercel deploy` in this folder, or drag it into a new project.
- **Netlify:** drag this folder onto Netlify Drop.
- **GitHub Pages:** push this folder to a repo, enable Pages on the branch.

No environment variables, no build command, no output-directory config —
the folder *is* the site. It also works opened from `file://` for the page
itself, though a real http(s) origin is recommended (Web Share and some
browser media policies behave better).

## Monetization placeholders (drop-in later)

- **Ad slots:** `index.html` contains two clearly marked containers —
  `<!-- AD SLOT: sidebar/banner -->` around `#ad-slot-top` and
  `#ad-slot-mid`. Paste an ad network's banner code inside either div when
  ads are switched on. Empty slots collapse to nothing (`display:none`
  while empty), so the site looks finished before ads exist.
- **Donate:** the `#donate` section lists BTC / USDT-TRC20 / SOL wallet
  lines as `TODO-ERAJ` placeholders in `index.html`. Replace each
  `TODO-ERAJ` with the real wallet address — the Copy buttons pick the
  address up automatically, no JS changes needed.

## Known risk

The resolvers (FxTwitter / VxTwitter) are **unofficial** third-party APIs.
They are free and CORS-open today, but they can change their response shape,
rate-limit, or disappear without notice — the app already falls back from
FxTwitter to VxTwitter and shows a clear error if both fail. If that ever
becomes a real problem and revenue exists to fund it, the official path is
still in `../code`: the original server uses the official X API v2 resolver
(pay-per-use) behind the same interface.

Also note: GIF conversion speed depends on the visitor's device. Short X
GIFs (a few seconds) convert in seconds on a modern phone; long or large
videos will be slow and may hit the 30 MB source limit — the MP4 download
always works regardless.
