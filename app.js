import { fetchMp4BlobWithFallback, resolveXPostMedia } from './lib/resolver.js';
import { LIMITS, parseXPostUrl, X2GifError } from './lib/url.js';
import { browserFFmpeg } from './vendor/ffmpeg-client.js';
import { generateQrSvg } from './vendor/qrcode.js';

// ---------- Public Donation Addresses (exact) ----------
const DONATE_WALLETS = {
  btc: {
    network: 'Bitcoin Native SegWit (BTC)',
    address: 'bc1q80agtyja544uj3ukuh8hahw7cd0m85rac6zd4r',
  },
  usdt: {
    network: 'USDT · Tron Network (TRC20)',
    address: 'TYZCgK8uBcPViEZhabFT3cuDaDj7qUMp58',
  },
  sol: {
    network: 'Solana (SOL)',
    address: 'H6NjysNSTqtgwdGbrUNoD8i4KKr4oJZKabBtRQy7HJMk',
  },
};

// ---------- DOM References ----------
const form = document.getElementById('convert-form');
const urlInput = document.getElementById('url-input');
const clearBtn = document.getElementById('clear-btn');
const pasteBtn = document.getElementById('paste-btn');
const convertBtn = document.getElementById('convert-btn');

const errorBanner = document.getElementById('error-banner');
const errorMessageEl = document.getElementById('error-message');
const errorCodeEl = document.getElementById('error-code');
const errorDismissBtn = document.getElementById('error-dismiss');

const loadingCard = document.getElementById('loading-card');
const loadingStatusText = document.getElementById('loading-status-text');
const cancelBtn = document.getElementById('cancel-btn');
const stepPills = {
  validate: document.querySelector('[data-step="validate"]'),
  resolve: document.querySelector('[data-step="resolve"]'),
  fetch: document.querySelector('[data-step="fetch"]'),
};

const resultCard = document.getElementById('result-card');
const resetBtn = document.getElementById('reset-btn');
const previewVideo = document.getElementById('preview-video');
const chipType = document.getElementById('chip-type');
const chipDims = document.getElementById('chip-dims');
const chipDuration = document.getElementById('chip-duration');
const chipSize = document.getElementById('chip-size');

const downloadMp4Btn = document.getElementById('download-mp4-btn');
const downloadMp4Label = document.getElementById('download-mp4-label');
const directMp4Fallback = document.getElementById('direct-mp4-fallback');

const convertGifBtn = document.getElementById('convert-gif-btn');
const convertGifLabel = document.getElementById('convert-gif-label');
const shareBtn = document.getElementById('share-btn');
const shareBtnLabel = document.getElementById('share-btn-label');

const gifProgressPanel = document.getElementById('gif-progress-panel');
const gifStageText = document.getElementById('gif-stage-text');
const gifPctText = document.getElementById('gif-pct-text');
const gifProgressFill = document.getElementById('gif-progress-fill');
const resultNotice = document.getElementById('result-notice');

// Donate DOM
const coinTabs = Array.from(document.querySelectorAll('.coin-tab'));
const donateQr = document.getElementById('donate-qr');
const donateNetwork = document.getElementById('donate-network');
const donateAddress = document.getElementById('donate-address');
const copyAddressBtn = document.getElementById('copy-address-btn');
const copyAddressLabel = document.getElementById('copy-address-label');

// ---------- App State ----------
let activeAbort = null;
let currentState = null; // { postId, resolved, mp4Blob, mp4ObjectUrl, gifBlob, gifSizeBytes }
let activeCoin = 'btc';
let isConvertingGif = false;

function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerBlobDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
}

function revokeCurrentUrls() {
  if (currentState?.mp4ObjectUrl) {
    URL.revokeObjectURL(currentState.mp4ObjectUrl);
  }
}

function showError(code, message) {
  errorCodeEl.textContent = code;
  errorMessageEl.textContent = message;
  errorBanner.hidden = false;
}

function hideError() {
  errorBanner.hidden = true;
}

function showNotice(text) {
  resultNotice.textContent = text;
  resultNotice.hidden = false;
}

function hideNotice() {
  resultNotice.hidden = true;
}

function setLoadingStep(step, text) {
  const order = ['validate', 'resolve', 'fetch'];
  const idx = order.indexOf(step);
  order.forEach((key, i) => {
    const el = stepPills[key];
    if (!el) return;
    el.classList.toggle('is-done', i < idx);
    el.classList.toggle('is-active', i === idx);
  });
  loadingStatusText.textContent = text;
}

function setBusy(busy) {
  convertBtn.disabled = busy;
  pasteBtn.disabled = busy;
  urlInput.disabled = busy;
}

function updateClearButton() {
  clearBtn.hidden = urlInput.value.trim().length === 0;
}

// ---------- Core Extraction Workflow ----------
async function handleExtract(e) {
  e.preventDefault();
  hideError();
  hideNotice();

  let parsed;
  try {
    parsed = parseXPostUrl(urlInput.value);
  } catch (err) {
    showError(err.code || 'INVALID_URL', err.message);
    urlInput.focus();
    return;
  }

  activeAbort?.abort();
  activeAbort = new AbortController();
  const { signal } = activeAbort;

  revokeCurrentUrls();
  currentState = null;
  isConvertingGif = false;

  resultCard.hidden = true;
  gifProgressPanel.hidden = true;
  loadingCard.hidden = false;
  setBusy(true);
  setLoadingStep('validate', 'Post URL validated…');

  try {
    setLoadingStep('resolve', 'Resolving public X post media…');
    const resolved = await resolveXPostMedia(parsed, signal);
    if (signal.aborted) return;

    setLoadingStep('fetch', 'Fetching MP4 stream from X CDN…');
    const mp4Blob = await fetchMp4BlobWithFallback(resolved);
    if (signal.aborted) return;

    const mp4ObjectUrl = mp4Blob ? URL.createObjectURL(mp4Blob) : null;

    currentState = {
      postId: parsed.postId,
      resolved,
      mp4Blob,
      mp4ObjectUrl,
      gifBlob: null,
      gifSizeBytes: null,
    };

    // Populate live preview — plays from blob URL (instant, zero re-fetch) or direct twimg URL fallback
    previewVideo.src = mp4ObjectUrl || resolved.mp4Url;
    previewVideo.poster = resolved.thumbnailUrl || '';
    previewVideo.load();
    previewVideo.play().catch(() => {});

    // Populate metadata chips (and refine from real video metadata once loaded)
    chipType.textContent = resolved.mediaType === 'gif' ? 'X GIF · MP4' : 'X VIDEO · MP4';
    chipDims.textContent =
      resolved.width && resolved.height ? `${resolved.width}×${resolved.height}` : 'HD';
    chipDuration.textContent =
      typeof resolved.durationSeconds === 'number' && resolved.durationSeconds > 0
        ? `${resolved.durationSeconds.toFixed(1)}s`
        : 'Loop';
    chipSize.textContent = mp4Blob ? formatBytes(mp4Blob.size) : 'Stream';

    // Update buttons
    downloadMp4Label.textContent = mp4Blob
      ? `Download MP4 for Instagram (${formatBytes(mp4Blob.size)})`
      : 'Download MP4 for Instagram';

    if (!mp4Blob) {
      directMp4Fallback.href = resolved.mp4Url;
      directMp4Fallback.hidden = false;
    } else {
      directMp4Fallback.hidden = true;
    }

    convertGifBtn.disabled = false;
    convertGifLabel.textContent = 'Convert to Looping GIF';
    shareBtnLabel.textContent =
      typeof navigator.share === 'function' && typeof navigator.canShare === 'function'
        ? 'Share to Instagram'
        : 'Save File';

    loadingCard.hidden = true;
    resultCard.hidden = false;
    setBusy(false);

    // Check actual decoded video duration & dimensions once metadata loads
    previewVideo.onloadedmetadata = () => {
      if (!currentState || currentState.postId !== parsed.postId) return;
      if (previewVideo.videoWidth && previewVideo.videoHeight) {
        chipDims.textContent = `${previewVideo.videoWidth}×${previewVideo.videoHeight}`;
      }
      if (Number.isFinite(previewVideo.duration) && previewVideo.duration > 0) {
        chipDuration.textContent = `${previewVideo.duration.toFixed(1)}s`;
        if (previewVideo.duration > LIMITS.MAX_SOURCE_DURATION_SECONDS) {
          showNotice(
            `This video is ${previewVideo.duration.toFixed(1)}s long. MP4 download works, but GIF conversion is limited to clips ≤ ${LIMITS.MAX_SOURCE_DURATION_SECONDS}s.`
          );
          convertGifBtn.disabled = true;
        }
      }
    };
  } catch (err) {
    if (signal.aborted) return;
    loadingCard.hidden = true;
    setBusy(false);
    if (err instanceof X2GifError) {
      showError(err.code, err.message);
    } else {
      showError('MEDIA_UNAVAILABLE', err?.message || 'Could not extract media from this post.');
    }
  }
}

// ---------- Download MP4 (with resilient fallback) ----------
async function handleDownloadMp4() {
  if (!currentState) return;
  hideNotice();

  const filename = `x2gif-${currentState.postId}.mp4`;

  // 1. Fast path: already-fetched blob
  if (currentState.mp4Blob) {
    triggerBlobDownload(currentState.mp4Blob, filename);
    showNotice(`Saved ${filename} — ready to upload to Instagram Reels, Feed, or Stories.`);
    return;
  }

  // 2. Retry blob fetch across both resolvers
  downloadMp4Btn.disabled = true;
  downloadMp4Label.textContent = 'Downloading MP4…';
  try {
    const blob = await fetchMp4BlobWithFallback(currentState.resolved);
    if (blob) {
      currentState.mp4Blob = blob;
      chipSize.textContent = formatBytes(blob.size);
      triggerBlobDownload(blob, filename);
      showNotice(`Saved ${filename} — ready to upload to Instagram.`);
      return;
    }

    // 3. Final fallback: direct link to MP4 URL (never dead-end)
    directMp4Fallback.href = currentState.resolved.mp4Url;
    directMp4Fallback.hidden = false;
    window.open(currentState.resolved.mp4Url, '_blank', 'noopener,noreferrer');
    showNotice('Opened direct MP4 link — long-press or right-click to save to your device.');
  } catch (err) {
    showNotice(err?.message || 'Could not fetch MP4 blob — use the direct MP4 link below.');
    directMp4Fallback.href = currentState.resolved.mp4Url;
    directMp4Fallback.hidden = false;
  } finally {
    downloadMp4Btn.disabled = false;
    downloadMp4Label.textContent = currentState.mp4Blob
      ? `Download MP4 for Instagram (${formatBytes(currentState.mp4Blob.size)})`
      : 'Download MP4 for Instagram';
  }
}

// ---------- Convert & Download True Looping GIF (in-browser ffmpeg.wasm) ----------
async function handleConvertOrDownloadGif() {
  if (!currentState || isConvertingGif) return;
  hideNotice();

  const filename = `x2gif-${currentState.postId}.gif`;

  // Already converted in this session -> instant download
  if (currentState.gifBlob) {
    triggerBlobDownload(currentState.gifBlob, filename);
    showNotice(`Saved ${filename} (${formatBytes(currentState.gifSizeBytes)}).`);
    return;
  }

  isConvertingGif = true;
  convertGifBtn.disabled = true;
  gifProgressPanel.hidden = false;
  gifStageText.textContent = 'Preparing source MP4…';
  gifPctText.textContent = '5%';
  gifProgressFill.style.width = '5%';

  try {
    let mp4Blob = currentState.mp4Blob;
    if (!mp4Blob) {
      mp4Blob = await fetchMp4BlobWithFallback(currentState.resolved);
      if (!mp4Blob) {
        throw new X2GifError(
          'MEDIA_UNAVAILABLE',
          'Browser could not fetch the MP4 bytes needed for GIF conversion. Try Download MP4 instead.'
        );
      }
      currentState.mp4Blob = mp4Blob;
    }

    const result = await browserFFmpeg.convertMp4ToGif(mp4Blob, {
      maxGifBytes: LIMITS.MAX_OUTPUT_GIF_BYTES,
      onStage: (stage) => {
        gifStageText.textContent = stage;
      },
      onProgress: (ratio) => {
        const pct = Math.max(8, Math.min(99, Math.round(ratio * 100)));
        gifPctText.textContent = `${pct}%`;
        gifProgressFill.style.width = `${pct}%`;
      },
    });

    currentState.gifBlob = result.blob;
    currentState.gifSizeBytes = result.sizeBytes;

    gifStageText.textContent = `GIF ready (${result.maxWidth}px @ ${result.fps}fps)`;
    gifPctText.textContent = '100%';
    gifProgressFill.style.width = '100%';

    convertGifLabel.textContent = `Download GIF (${formatBytes(result.sizeBytes)})`;
    triggerBlobDownload(result.blob, filename);
    showNotice(
      `Converted locally & saved ${filename} (${formatBytes(result.sizeBytes)}). Your file never left your device.`
    );
  } catch (err) {
    gifProgressPanel.hidden = true;
    const msg =
      err?.message === 'GIF_TOO_LARGE'
        ? 'GIF exceeded the 10 MB limit even after downscaling. Use Download MP4 instead.'
        : err?.message || 'In-browser GIF conversion failed. Try Download MP4 instead.';
    showNotice(msg);
  } finally {
    isConvertingGif = false;
    convertGifBtn.disabled = false;
  }
}

// ---------- Native Share (Web Share API with file + download fallback) ----------
async function handleShare() {
  if (!currentState) return;
  hideNotice();

  let blob = currentState.mp4Blob;
  let filename = `x2gif-${currentState.postId}.mp4`;
  let mimeType = 'video/mp4';

  if (!blob) {
    blob = await fetchMp4BlobWithFallback(currentState.resolved);
    if (blob) currentState.mp4Blob = blob;
  }

  if (!blob) {
    window.open(currentState.resolved.mp4Url, '_blank', 'noopener,noreferrer');
    showNotice('Opened direct MP4 link to save and share to Instagram.');
    return;
  }

  const file = new File([blob], filename, { type: mimeType });
  const shareData = {
    files: [file],
    title: 'X2GIF — Ready for Instagram',
    text: 'Converted with X2GIF',
  };

  if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare(shareData)) {
    try {
      await navigator.share(shareData);
      showNotice('Shared via your device share sheet.');
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }

  // Reliable download fallback
  triggerBlobDownload(blob, filename);
  showNotice('Browser share sheet unavailable — downloaded the MP4 so you can upload it directly to Instagram.');
}

// ---------- Donate Tabs + Local QR Generation ----------
function renderDonateCoin(coinKey) {
  const wallet = DONATE_WALLETS[coinKey];
  if (!wallet) return;
  activeCoin = coinKey;

  coinTabs.forEach((tab) => {
    const selected = tab.dataset.coin === coinKey;
    tab.classList.toggle('is-active', selected);
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
  });

  donateNetwork.textContent = wallet.network;
  donateAddress.textContent = wallet.address;
  donateQr.innerHTML = generateQrSvg(wallet.address, {
    quietZone: 2,
    darkColor: '#09090b',
    lightColor: '#ffffff',
  });
  copyAddressLabel.textContent = 'Copy Address';
}

async function handleCopyAddress() {
  const wallet = DONATE_WALLETS[activeCoin];
  if (!wallet) return;
  try {
    await navigator.clipboard.writeText(wallet.address);
    copyAddressLabel.textContent = 'Copied!';
    setTimeout(() => {
      copyAddressLabel.textContent = 'Copy Address';
    }, 1800);
  } catch {
    // Fallback selection
    const range = document.createRange();
    range.selectNodeContents(donateAddress);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    copyAddressLabel.textContent = 'Selected — press Ctrl/Cmd+C';
  }
}

// ---------- Event Bindings ----------
form.addEventListener('submit', handleExtract);

urlInput.addEventListener('input', () => {
  updateClearButton();
  if (!errorBanner.hidden) hideError();
});

clearBtn.addEventListener('click', () => {
  urlInput.value = '';
  updateClearButton();
  hideError();
  urlInput.focus();
});

pasteBtn.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text && text.trim()) {
      urlInput.value = text.trim();
      updateClearButton();
      hideError();
    } else {
      showError('INVALID_URL', 'Clipboard is empty — copy a public X post link first.');
    }
  } catch {
    showError('INVALID_URL', 'Clipboard access was blocked — paste directly into the input box.');
    urlInput.focus();
  }
});

cancelBtn.addEventListener('click', () => {
  activeAbort?.abort();
  loadingCard.hidden = true;
  setBusy(false);
});

resetBtn.addEventListener('click', () => {
  activeAbort?.abort();
  revokeCurrentUrls();
  currentState = null;
  previewVideo.pause();
  previewVideo.removeAttribute('src');
  resultCard.hidden = true;
  gifProgressPanel.hidden = true;
  hideNotice();
  hideError();
  urlInput.value = '';
  updateClearButton();
  urlInput.focus();
});

errorDismissBtn.addEventListener('click', hideError);
downloadMp4Btn.addEventListener('click', handleDownloadMp4);
convertGifBtn.addEventListener('click', handleConvertOrDownloadGif);
shareBtn.addEventListener('click', handleShare);

coinTabs.forEach((tab) => {
  tab.addEventListener('click', () => renderDonateCoin(tab.dataset.coin));
});
copyAddressBtn.addEventListener('click', handleCopyAddress);

// Initial render
renderDonateCoin('btc');
updateClearButton();
