'use strict';

/* X2GIF — fully static, zero-server.
 * Flow: parse X URL -> FxTwitter API -> (fallback) VxTwitter API -> direct
 * video.twimg.com MP4 (all CORS-open) -> preview / MP4 download / in-browser
 * GIF conversion with ffmpeg.wasm (lazy-loaded, single-thread core). */

// ---------------------------------------------------------------------------
// URL parsing — mirrors packages/shared/src/url.ts in ../code
// ---------------------------------------------------------------------------
var ALLOWED_X_HOSTNAMES = new Set([
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
]);

var USER_STATUS_REGEX =
  /^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,20})(?:\/(?:photo|video)\/\d+)?\/?$/;
var INTERNAL_STATUS_REGEX = /^\/i\/(?:web\/)?status\/(\d{1,20})\/?$/;

function parseXPostUrl(rawInput) {
  var trimmed = String(rawInput || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('Please paste an X post link.');
  }

  var parsed;
  try {
    parsed = new URL(trimmed);
  } catch (e) {
    throw new Error('That does not look like a valid URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http(s) X post URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    throw new Error('Custom ports are not allowed.');
  }

  var hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_X_HOSTNAMES.has(hostname)) {
    throw new Error('Only x.com and twitter.com post URLs are supported.');
  }

  var userMatch = USER_STATUS_REGEX.exec(parsed.pathname);
  if (userMatch) {
    return { username: userMatch[1], postId: userMatch[2] };
  }

  var internalMatch = INTERNAL_STATUS_REGEX.exec(parsed.pathname);
  if (internalMatch) {
    return { username: null, postId: internalMatch[1] };
  }

  throw new Error(
    'URL must point to a specific X post (for example, https://x.com/user/status/123456789).'
  );
}

// ---------------------------------------------------------------------------
// Resolvers — FxTwitter first, VxTwitter fallback
// Returns: { kind: 'gif'|'video', mp4Url, width, height, thumbnailUrl }
// ---------------------------------------------------------------------------
function pickFxMedia(data) {
  var tweet = data && data.tweet;
  var all = tweet && tweet.media && tweet.media.all;
  if (!Array.isArray(all) || all.length === 0) return null;

  var gif = null;
  var video = null;
  var hasPhoto = false;
  for (var i = 0; i < all.length; i++) {
    var m = all[i];
    if (!m || !m.url) continue;
    if (m.type === 'gif' && !gif) gif = m;
    else if (m.type === 'video' && !video) video = m;
    else if (m.type === 'photo') hasPhoto = true;
  }
  var chosen = gif || video;
  if (!chosen) return hasPhoto ? { photoOnly: true } : null;
  return {
    kind: gif ? 'gif' : 'video',
    mp4Url: chosen.url,
    width: chosen.width || 0,
    height: chosen.height || 0,
    thumbnailUrl: chosen.thumbnail_url || '',
  };
}

function pickVxMedia(data) {
  var extended = data && data.media_extended;
  var gif = null;
  var video = null;
  if (Array.isArray(extended)) {
    for (var i = 0; i < extended.length; i++) {
      var m = extended[i];
      if (!m || !m.url) continue;
      if (m.type === 'gif' && !gif) gif = m;
      else if (m.type === 'video' && !video) video = m;
    }
  }
  var chosen = gif || video;
  if (!chosen) {
    // VxTwitter returns photos in mediaURLs with no media_extended entries.
    var urls = data && data.mediaURLs;
    if (Array.isArray(urls) && urls.length > 0) return { photoOnly: true };
    return null;
  }
  return {
    kind: gif ? 'gif' : 'video',
    mp4Url: chosen.url,
    width: (chosen.size && chosen.size.width) || 0,
    height: (chosen.size && chosen.size.height) || 0,
    thumbnailUrl: chosen.thumbnail_url || '',
  };
}

async function fetchJson(url) {
  var res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function resolvePost(username, postId) {
  var user = username || 'i';
  var errors = [];

  try {
    var fx = await fetchJson(
      'https://api.fxtwitter.com/' + encodeURIComponent(user) + '/status/' + postId
    );
    var fxMedia = pickFxMedia(fx);
    if (fxMedia && fxMedia.mp4Url) return fxMedia;
    if (fxMedia && fxMedia.photoOnly) {
      throw new Error('PHOTO_ONLY');
    }
    errors.push('fxtwitter: no media');
  } catch (e) {
    if (e.message === 'PHOTO_ONLY') throw e;
    errors.push('fxtwitter: ' + e.message);
  }

  try {
    var vx = await fetchJson(
      'https://api.vxtwitter.com/' + encodeURIComponent(user) + '/status/' + postId
    );
    var vxMedia = pickVxMedia(vx);
    if (vxMedia && vxMedia.mp4Url) return vxMedia;
    if (vxMedia && vxMedia.photoOnly) {
      throw new Error('PHOTO_ONLY');
    }
    errors.push('vxtwitter: no media');
  } catch (e) {
    if (e.message === 'PHOTO_ONLY') throw e;
    errors.push('vxtwitter: ' + e.message);
  }

  console.warn('X2GIF resolver errors:', errors.join(' | '));
  throw new Error('NOT_FOUND');
}

// ---------------------------------------------------------------------------
// Download / share helpers — pattern mirrors apps/web/src/lib/share.ts
// ---------------------------------------------------------------------------
function triggerBlobDownload(blob, filename) {
  var objectUrl = URL.createObjectURL(blob);
  var anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 10000);
}

function supportsFileSharing() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  );
}

async function shareOrDownloadFile(blob, filename, mimeType) {
  var file = new File([blob], filename, { type: mimeType });
  if (supportsFileSharing()) {
    var shareData = { files: [file], title: 'X2GIF Animation' };
    if (navigator.canShare(shareData)) {
      try {
        await navigator.share(shareData);
        return 'Shared via your device share sheet.';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return 'Share cancelled.';
        }
        // fall through to download fallback
      }
    }
  }
  triggerBlobDownload(blob, filename);
  return 'Native file sharing is not supported here — downloaded the file instead, so you can post it from your gallery.';
}

// ---------------------------------------------------------------------------
// State + DOM
// ---------------------------------------------------------------------------
var MAX_SOURCE_BYTES = 30 * 1024 * 1024; // mirrors server MAX_SOURCE_SIZE_BYTES
var MAX_GIF_BYTES = 10 * 1024 * 1024;    // mirrors server MAX_OUTPUT_GIF_BYTES

var state = {
  postId: null,
  media: null,        // resolver result
  sourceBlob: null,   // fetched MP4 blob (cached across actions)
  gifBlob: null,      // converted GIF blob (cached)
  busy: false,
};

var els = {};
function el(id) { return document.getElementById(id); }

function showStatus(text) {
  els.status.textContent = text || '';
  els.status.classList.toggle('hidden', !text);
}
function showError(text) {
  els.error.textContent = text || '';
  els.error.classList.toggle('hidden', !text);
}
function showNote(text) {
  els.actionNote.textContent = text || '';
  els.actionNote.classList.toggle('hidden', !text);
}
function setButtonsDisabled(disabled) {
  var buttons = [els.convertBtn, els.downloadMp4Btn, els.downloadGifBtn, els.shareBtn];
  for (var i = 0; i < buttons.length; i++) {
    if (buttons[i]) buttons[i].disabled = !!disabled;
  }
}
function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

// Fetch (and cache) the source MP4 blob from video.twimg.com (CORS-open).
async function getSourceBlob() {
  if (state.sourceBlob) return state.sourceBlob;
  var res = await fetch(state.media.mp4Url);
  if (!res.ok) throw new Error('Could not download the video from X (HTTP ' + res.status + ').');
  var blob = await res.blob();
  if (blob.size > MAX_SOURCE_BYTES) {
    throw new Error(
      'This video is too large (' + formatBytes(blob.size) + '). X2GIF supports sources up to ' +
      formatBytes(MAX_SOURCE_BYTES) + '.'
    );
  }
  state.sourceBlob = blob;
  return blob;
}

// ---------------------------------------------------------------------------
// GIF conversion — ffmpeg.wasm, lazy-loaded on first click.
// Single-threaded @ffmpeg/core (no COOP/COEP headers required).
// ---------------------------------------------------------------------------
var FFMPEG_VERSIONS = {
  ffmpeg: '0.12.15',
  core: '0.12.10',
  util: '0.12.2',
};
var CDN_BASE = 'https://unpkg.com';

var ffmpegInstance = null;
var ffmpegLoadPromise = null;
var progressBase = 0; // 0 for palette pass, 0.5 for paletteuse pass

function setProgress(fraction, text) {
  var pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  els.progressBar.style.width = pct + '%';
  if (text) els.progressText.textContent = text;
  return pct;
}

async function loadFfmpeg() {
  if (ffmpegInstance) return ffmpegInstance;
  if (ffmpegLoadPromise) return ffmpegLoadPromise;

  ffmpegLoadPromise = (async function () {
    setProgress(0, 'Loading GIF engine (one-time download, ~30 MB)…');
    // Self-hosted @ffmpeg/ffmpeg + @ffmpeg/util ESM builds (vendor/): importing
    // them from a CDN breaks GIF conversion, because the FFmpeg class spawns
    // its worker from a URL relative to its own module — cross-origin workers
    // are blocked by browsers. Same-origin vendor files make it just work.
    var ffmpegMod = await import('./vendor/ffmpeg/index.js');
    var utilMod = await import('./vendor/util/index.js');
    var toBlobURL = utilMod.toBlobURL;

    var ff = new ffmpegMod.FFmpeg();
    ff.on('progress', function (event) {
      var overall = progressBase + (event.progress || 0) * 0.5;
      var pct = setProgress(overall);
      els.progressText.textContent =
        (progressBase === 0 ? 'Building colour palette… ' : 'Rendering GIF… ') + pct + '%';
    });

    var coreBase = CDN_BASE + '/@ffmpeg/core@' + FFMPEG_VERSIONS.core + '/dist/esm';
    await ff.load({
      coreURL: await toBlobURL(coreBase + '/ffmpeg-core.js', 'text/javascript'),
      wasmURL: await toBlobURL(coreBase + '/ffmpeg-core.wasm', 'application/wasm'),
    });

    ffmpegInstance = ff;
    return ff;
  })();

  return ffmpegLoadPromise;
}

// Same recipe as the server (apps/api/src/media/ffmpeg.ts generateGif):
// two-pass palettegen/paletteuse, fps 15, scale min(480,iw) lanczos, -loop 0,
// stepping down to fps12/360 and fps10/280 while output exceeds 10 MB.
async function convertToGif(sourceBlob) {
  var ff = await loadFfmpeg();
  var utilMod = await import('./vendor/util/index.js');
  var fetchFile = utilMod.fetchFile;

  await ff.writeFile('input.mp4', await fetchFile(sourceBlob));

  var attempts = [
    { fps: 15, maxWidth: 480 },
    { fps: 12, maxWidth: 360 },
    { fps: 10, maxWidth: 280 },
  ];

  try {
    for (var i = 0; i < attempts.length; i++) {
      var attempt = attempts[i];
      var baseFilter =
        'fps=' + attempt.fps + ",scale='min(" + attempt.maxWidth + ",iw)':-1:flags=lanczos";

      progressBase = 0;
      setProgress(0, 'Building colour palette… 0%');
      await ff.exec([
        '-i', 'input.mp4',
        '-vf', baseFilter + ',palettegen=stats_mode=diff',
        'palette.png',
      ]);

      progressBase = 0.5;
      setProgress(0.5, 'Rendering GIF… 50%');
      await ff.exec([
        '-i', 'input.mp4',
        '-i', 'palette.png',
        '-lavfi', baseFilter + '[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',
        '-loop', '0',
        'output.gif',
      ]);

      var data = await ff.readFile('output.gif');
      var blob = new Blob([data], { type: 'image/gif' });
      if (blob.size <= MAX_GIF_BYTES) {
        setProgress(1, 'Done — GIF is ' + formatBytes(blob.size) + '.');
        return blob;
      }
      // Too big — step down and retry (mirrors the server behaviour).
      await ff.deleteFile('output.gif').catch(function () {});
    }
    throw new Error(
      'The GIF came out larger than ' + formatBytes(MAX_GIF_BYTES) +
      ' even at the smallest size. Try the MP4 instead — Instagram prefers it anyway.'
    );
  } finally {
    progressBase = 0;
    for (var f = 0; f < 3; f++) {
      var name = ['input.mp4', 'palette.png', 'output.gif'][f];
      try { await ff.deleteFile(name); } catch (e) { /* already gone */ }
    }
  }
}

// ---------------------------------------------------------------------------
// Main flow
// ---------------------------------------------------------------------------
async function handleConvertSubmit(event) {
  event.preventDefault();
  if (state.busy) return;

  showError('');
  showNote('');
  els.result.classList.add('hidden');
  state.media = null;
  state.sourceBlob = null;
  state.gifBlob = null;
  state.postId = null;

  var parsed;
  try {
    parsed = parseXPostUrl(els.urlInput.value);
  } catch (e) {
    showError(e.message);
    return;
  }
  state.postId = parsed.postId;

  state.busy = true;
  setButtonsDisabled(true);
  showStatus('Finding that post on X…');

  try {
    var media = await resolvePost(parsed.username, parsed.postId);
    state.media = media;

    els.preview.src = media.mp4Url;
    if (media.thumbnailUrl) els.preview.poster = media.thumbnailUrl;
    els.preview.load();

    var dims = media.width && media.height ? media.width + '×' + media.height : 'unknown size';
    els.resultMeta.textContent =
      (media.kind === 'gif' ? 'Animated GIF post' : 'Video post') + ' · ' + dims +
      ' · Post ' + parsed.postId;
    els.videoNote.classList.toggle('hidden', media.kind !== 'video');
    els.result.classList.remove('hidden');
    showStatus('');
  } catch (e) {
    showStatus('');
    if (e.message === 'PHOTO_ONLY') {
      showError('That post only contains photos — there is no GIF or video to convert. Try a post with an animated GIF.');
    } else if (e.message === 'NOT_FOUND') {
      showError('Could not find that post. It may be private, deleted, or X is rate-limiting right now. Check the link and try again.');
    } else {
      showError('Something went wrong while fetching that post. Check your connection and try again.');
      console.warn('X2GIF resolve failed:', e);
    }
  } finally {
    state.busy = false;
    setButtonsDisabled(false);
  }
}

async function handleDownloadMp4() {
  if (!state.media || state.busy) return;
  state.busy = true;
  setButtonsDisabled(true);
  showError('');
  showNote('');
  showStatus('Downloading MP4…');
  try {
    var blob = await getSourceBlob();
    triggerBlobDownload(blob, 'x2gif-' + state.postId + '.mp4');
    showNote('MP4 saved (' + formatBytes(blob.size) + '). Post it straight to Instagram.');
  } catch (e) {
    showError(e.message);
  } finally {
    showStatus('');
    state.busy = false;
    setButtonsDisabled(false);
  }
}

async function handleDownloadGif() {
  if (!state.media || state.busy) return;
  state.busy = true;
  setButtonsDisabled(true);
  showError('');
  showNote('');
  showStatus('');
  els.gifProgress.classList.remove('hidden');
  setProgress(0, 'Preparing…');
  try {
    if (!state.gifBlob) {
      var source = await getSourceBlob();
      state.gifBlob = await convertToGif(source);
    } else {
      setProgress(1, 'GIF already converted — downloading again.');
    }
    triggerBlobDownload(state.gifBlob, 'x2gif-' + state.postId + '.gif');
    showNote('GIF saved (' + formatBytes(state.gifBlob.size) + '). It loops forever.');
  } catch (e) {
    showError('GIF conversion failed: ' + e.message);
    console.warn('X2GIF GIF conversion failed:', e);
  } finally {
    state.busy = false;
    setButtonsDisabled(false);
  }
}

async function handleShare() {
  if (!state.media || state.busy) return;
  state.busy = true;
  setButtonsDisabled(true);
  showError('');
  showNote('');
  showStatus('Preparing file to share…');
  try {
    // Share the GIF if it has already been converted, otherwise the MP4.
    if (state.gifBlob) {
      showNote(await shareOrDownloadFile(state.gifBlob, 'x2gif-' + state.postId + '.gif', 'image/gif'));
    } else {
      var blob = await getSourceBlob();
      showNote(await shareOrDownloadFile(blob, 'x2gif-' + state.postId + '.mp4', 'video/mp4'));
    }
  } catch (e) {
    showError('Sharing failed: ' + e.message);
  } finally {
    showStatus('');
    state.busy = false;
    setButtonsDisabled(false);
  }
}

// ---------------------------------------------------------------------------
// Donate copy buttons
// ---------------------------------------------------------------------------
function handleCopy(event) {
  var key = event.currentTarget.getAttribute('data-copy');
  var code = document.querySelector('.wallet[data-wallet="' + key + '"]');
  if (!code) return;
  var text = code.textContent.trim();
  var btn = event.currentTarget;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      btn.textContent = 'Copied';
      setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
    });
  }
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', function () {
  els.form = el('convert-form');
  els.urlInput = el('url-input');
  els.convertBtn = el('convert-btn');
  els.status = el('status');
  els.error = el('error');
  els.result = el('result');
  els.preview = el('preview');
  els.resultMeta = el('result-meta');
  els.videoNote = el('video-note');
  els.downloadMp4Btn = el('download-mp4-btn');
  els.downloadGifBtn = el('download-gif-btn');
  els.shareBtn = el('share-btn');
  els.gifProgress = el('gif-progress');
  els.progressBar = el('progress-bar');
  els.progressText = el('progress-text');
  els.actionNote = el('action-note');

  els.form.addEventListener('submit', handleConvertSubmit);
  els.downloadMp4Btn.addEventListener('click', handleDownloadMp4);
  els.downloadGifBtn.addEventListener('click', handleDownloadGif);
  els.shareBtn.addEventListener('click', handleShare);

  var copyBtns = document.querySelectorAll('.copy-btn');
  for (var i = 0; i < copyBtns.length; i++) {
    copyBtns[i].addEventListener('click', handleCopy);
  }
});
