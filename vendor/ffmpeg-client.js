/**
 * Same-origin FFmpeg WASM client wrapper.
 * Spawns ./vendor/ffmpeg-worker.js (same-origin) and loads the single-threaded
 * @ffmpeg/core UMD JS + WASM via Blob URLs (with unpkg -> jsDelivr fallback).
 */

const CORE_CDNS = [
  'https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd',
  'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd',
];

async function fetchAsBlobURL(url, mimeType, onProgress) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (${res.status})`);
  }

  const total = Number(res.headers.get('content-length') || 0);
  if (!res.body || !total || !onProgress) {
    const buf = await res.arrayBuffer();
    return URL.createObjectURL(new Blob([buf], { type: mimeType }));
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(Math.min(1, loaded / total));
    }
  }
  return URL.createObjectURL(new Blob(chunks, { type: mimeType }));
}

export class BrowserFFmpeg {
  constructor() {
    this.worker = null;
    this.loaded = false;
    this.loadingPromise = null;
    this.reqId = 0;
    this.pending = new Map();
    this.onProgress = null;
    this.onStage = null;
  }

  _ensureWorker() {
    if (this.worker) return this.worker;
    // Same-origin worker URL resolved relative to this module
    const workerUrl = new URL('./ffmpeg-worker.js', import.meta.url);
    this.worker = new Worker(workerUrl);

    this.worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'PROGRESS' && this.onProgress) {
        this.onProgress(msg.progress);
        return;
      }
      if (msg.type === 'STAGE' && this.onStage) {
        this.onStage(msg.stage);
        return;
      }
      if (msg.type === 'LOG') return;

      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.type === 'OK') entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || 'FFmpeg worker error'));
    };

    this.worker.onerror = (err) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(err.message || 'FFmpeg worker crashed.'));
      }
      this.pending.clear();
      this.loaded = false;
      this.worker = null;
    };

    return this.worker;
  }

  _call(type, payload, transfer = []) {
    const worker = this._ensureWorker();
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, payload }, transfer);
    });
  }

  async load({ onDownloadProgress, onStage } = {}) {
    if (this.loaded) return;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      let lastError = null;
      for (const baseUrl of CORE_CDNS) {
        try {
          if (onStage) onStage('Loading in-browser FFmpeg engine (~31 MB, cached once)…');
          const [coreBlobURL, wasmBlobURL] = await Promise.all([
            fetchAsBlobURL(`${baseUrl}/ffmpeg-core.js`, 'text/javascript'),
            fetchAsBlobURL(`${baseUrl}/ffmpeg-core.wasm`, 'application/wasm', onDownloadProgress),
          ]);

          if (onStage) onStage('Initializing WebAssembly runtime…');
          await this._call('LOAD', { coreBlobURL, wasmBlobURL });
          this.loaded = true;
          return;
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError || new Error('Could not load FFmpeg WebAssembly engine.');
    })();

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  async convertMp4ToGif(mp4Blob, { maxGifBytes = 10 * 1024 * 1024, onProgress, onStage } = {}) {
    this.onProgress = onProgress || null;
    this.onStage = onStage || null;

    await this.load({
      onDownloadProgress: (p) => {
        if (onProgress) onProgress(Math.round(p * 35) / 100);
      },
      onStage,
    });

    const inputBuffer = await mp4Blob.arrayBuffer();
    const result = await this._call(
      'CONVERT_GIF',
      { inputBuffer, maxGifBytes },
      [inputBuffer]
    );

    return {
      blob: new Blob([result.buffer], { type: 'image/gif' }),
      sizeBytes: result.sizeBytes,
      fps: result.fps,
      maxWidth: result.maxWidth,
    };
  }
}

export const browserFFmpeg = new BrowserFFmpeg();
