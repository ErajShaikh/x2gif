/**
 * Same-origin FFmpeg WASM Web Worker.
 * Self-hosted under /vendor/ so browsers NEVER block it as a cross-origin worker.
 * Loads single-threaded @ffmpeg/core via same-origin Blob URLs (works on GitHub Pages
 * and Cloudflare Pages without COOP/COEP headers).
 */

let ffmpeg = null;

function safeUnlink(name) {
  try {
    ffmpeg.FS.unlink(name);
  } catch {
    // File may not exist
  }
}

async function handleLoad({ coreBlobURL, wasmBlobURL }) {
  if (ffmpeg) return true;

  // Classic worker importScripts loads the UMD @ffmpeg/core bundle from same-origin Blob URL
  importScripts(coreBlobURL);

  if (typeof self.createFFmpegCore !== 'function') {
    throw new Error('FFmpeg core bundle did not expose createFFmpegCore.');
  }

  const configPayload = btoa(JSON.stringify({ wasmURL: wasmBlobURL }));
  ffmpeg = await self.createFFmpegCore({
    mainScriptUrlOrBlob: `${coreBlobURL}#${configPayload}`,
  });

  ffmpeg.setLogger(({ message }) => {
    if (message) {
      self.postMessage({ type: 'LOG', message });
    }
  });

  ffmpeg.setProgress(({ progress }) => {
    if (typeof progress === 'number' && Number.isFinite(progress)) {
      self.postMessage({
        type: 'PROGRESS',
        progress: Math.max(0, Math.min(1, progress)),
      });
    }
  });

  return true;
}

/**
 * Converts an MP4 Uint8Array into a looping, two-pass palette-optimized GIF.
 * Uses the exact X2GIF recipe:
 *   palettegen=stats_mode=diff + paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle
 *   stepping down fps15/480px -> 12/360px -> 10/280px to keep GIF <= maxGifBytes (10MB).
 */
async function handleConvertGif({ inputBuffer, maxGifBytes }) {
  if (!ffmpeg) {
    throw new Error('FFmpeg core is not loaded.');
  }

  const inputName = 'input.mp4';
  const paletteName = 'palette.png';
  const outputName = 'output.gif';

  const attempts = [
    { fps: 15, maxWidth: 480 },
    { fps: 12, maxWidth: 360 },
    { fps: 10, maxWidth: 280 },
  ];

  safeUnlink(inputName);
  ffmpeg.FS.writeFile(inputName, new Uint8Array(inputBuffer));

  try {
    for (let i = 0; i < attempts.length; i += 1) {
      const { fps, maxWidth } = attempts[i];
      const baseFilter = `fps=${fps},scale='min(${maxWidth},iw)':-1:flags=lanczos`;

      self.postMessage({
        type: 'STAGE',
        stage: i === 0 ? 'Building color palette…' : `Optimizing size (${maxWidth}px @ ${fps}fps)…`,
        attempt: i + 1,
      });

      safeUnlink(paletteName);
      safeUnlink(outputName);

      // Pass 1: Palette generation
      const p1 = ffmpeg.exec(
        '-hide_banner',
        '-y',
        '-i',
        inputName,
        '-vf',
        `${baseFilter},palettegen=stats_mode=diff`,
        paletteName
      );
      if (p1 !== 0) {
        throw new Error(`FFmpeg palette pass exited with code ${p1}.`);
      }

      self.postMessage({
        type: 'STAGE',
        stage: i === 0 ? 'Encoding looping GIF…' : `Re-encoding GIF (${maxWidth}px)…`,
        attempt: i + 1,
      });

      // Pass 2: Palette application with Bayer dithering
      const p2 = ffmpeg.exec(
        '-hide_banner',
        '-y',
        '-i',
        inputName,
        '-i',
        paletteName,
        '-lavfi',
        `${baseFilter}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
        '-loop',
        '0',
        outputName
      );
      if (p2 !== 0) {
        throw new Error(`FFmpeg GIF pass exited with code ${p2}.`);
      }

      const outData = ffmpeg.FS.readFile(outputName);
      if (outData.byteLength > 0 && outData.byteLength <= maxGifBytes) {
        const copy = new Uint8Array(outData);
        return {
          buffer: copy.buffer,
          sizeBytes: copy.byteLength,
          fps,
          maxWidth,
        };
      }
    }

    throw new Error('GIF_TOO_LARGE');
  } finally {
    safeUnlink(inputName);
    safeUnlink(paletteName);
    safeUnlink(outputName);
  }
}

self.onmessage = async (event) => {
  const { id, type, payload } = event.data;
  try {
    if (type === 'LOAD') {
      await handleLoad(payload);
      self.postMessage({ id, type: 'OK' });
    } else if (type === 'CONVERT_GIF') {
      const result = await handleConvertGif(payload);
      self.postMessage({ id, type: 'OK', result }, [result.buffer]);
    } else {
      throw new Error(`Unknown worker message: ${type}`);
    }
  } catch (err) {
    self.postMessage({
      id,
      type: 'ERROR',
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
