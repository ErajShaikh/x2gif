# X2GIF — Static Zero-Backend X GIF to Instagram MP4 & GIF Converter

100% client-side, zero-budget, drag-and-drop deployable web app. Paste a public X (Twitter) GIF or short video link, preview it instantly, download an Instagram-ready MP4, or encode a true looping `.gif` directly in your browser using `ffmpeg.wasm`.

- **Zero backend / zero API keys / zero paid services**
- **100% private:** Your files never leave your device. No analytics, no cookies, no trackers, no external fonts.
- **Same-origin FFmpeg worker:** Self-hosted `/vendor/ffmpeg-worker.js` and `/vendor/ffmpeg-client.js` eliminate the cross-origin Worker trap on static hosts, loading single-threaded `@ffmpeg/core@0.12.6` via Blob URLs (works without COOP/COEP headers).

---

## Architecture

```text
x2gif-static/
├── index.html               # Full static page, strict CSP, hero converter, FAQ, donate, collapsible ad slots
├── styles.css               # Dark obsidian/glass/aurora UI, system font stack, shimmer skeletons, animations
├── app.js                   # Main controller (validation, preview, resilient MP4 download, GIF conversion, Web Share, Donate QR)
├── lib/
│   ├── url.js               # Strict x.com/twitter.com URL validator + video.twimg.com / pbs.twimg.com allowlist
│   └── resolver.js          # Primary api.fxtwitter.com + fallback api.vxtwitter.com client-side resolver
└── vendor/
    ├── ffmpeg-client.js     # Same-origin FFmpeg WASM client (unpkg -> jsDelivr fallback via toBlobURL)
    ├── ffmpeg-worker.js     # Same-origin Web Worker (2-pass palettegen stats_mode=diff + bayer_scale=5, 15/480 -> 12/360 -> 10/280, <=10MB)
    └── qrcode.js            # Zero-dependency local ISO/IEC 18004 SVG QR generator (no external QR API)
```

---

## Deploy for Free (Drag-and-Drop, Zero Build Step)

### Cloudflare Pages
1. Open [Cloudflare Dashboard](https://dash.cloudflare.com) → **Workers & Pages** → **Create** → **Pages** → **Upload assets**.
2. Drag and drop the `x2gif-static/` folder.
3. Click **Deploy site** — live instantly on `*.pages.dev` with HTTPS.

### GitHub Pages
1. Push the contents of `x2gif-static/` to a GitHub repository (root or `/docs`).
2. Go to **Settings → Pages → Build and deployment → Deploy from a branch**.
3. Select your branch and folder, then save.

### Local Testing
Serve with any static HTTP server (required for ES modules and same-origin Web Workers):

```bash
cd x2gif-static
python3 -m http.server 8080
# Open http://localhost:8080
```

---

## Where Ad Slots & Wallet Addresses Live

### Adsterra Ad Slots (`index.html`)
Four pre-placed containers automatically collapse to `0px` (`:empty { display: none; }`) until you paste your ad scripts inside them:
- `#ad-slot-top` (`data-ad-slot="top-banner"`) — above the hero
- `#ad-slot-mid` (`data-ad-slot="mid-banner"`) — between the converter and "How it works"
- `#ad-slot-sidebar-left` (`data-ad-slot="sidebar-left"`) — desktop left rail (`>=1200px`)
- `#ad-slot-sidebar-right` (`data-ad-slot="sidebar-right"`) — desktop right rail (`>=1200px`)

*(Note: When adding third-party ad scripts later, update the `Content-Security-Policy` `<meta>` tag in `index.html` to allow your ad network's script/frame origins.)*

### Crypto Donation Addresses (`app.js`)
Edit `DONATE_WALLETS` at the top of `app.js` (lines 7–20). QR codes update automatically on load via the bundled `/vendor/qrcode.js`.
- **BTC:** `bc1q80agtyja544uj3ukuh8hahw7cd0m85rac6zd4r`
- **USDT (Tron / TRC20):** `TYZCgK8uBcPViEZhabFT3cuDaDj7qUMp58`
- **SOL:** `H6NjysNSTqtgwdGbrUNoD8i4KKr4oJZKabBtRQy7HJMk`

---

## Browser Verification Checklist (Run on an Internet-Connected Machine)

Test in desktop Chrome and mobile viewport (`390×844`):
- **(a) Public GIF post:** `https://x.com/swirli_e/status/2029903236484796464` — preview autoplays/loops, MP4 downloads as `x2gif-2029903236484796464.mp4`, GIF converts via `ffmpeg.wasm` and downloads as `x2gif-2029903236484796464.gif`.
- **(b) Photo-only post:** Displays clean `NO_ANIMATED_MEDIA` error banner.
- **(c) Normal short video post (≤10s):** Preview plays, MP4 downloads, GIF converts.
- **(d) Fake/deleted post ID:** Displays clean `POST_NOT_FOUND` error banner.
