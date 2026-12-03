/**
 * Free, zero-API-key client-side X media resolver.
 * Primary:  https://api.fxtwitter.com/{user}/status/{postId}
 * Fallback: https://api.vxtwitter.com/{user}/status/{postId}
 *
 * Both endpoints return Access-Control-Allow-Origin: * and direct video.twimg.com MP4s.
 * Supports animated GIF posts AND normal video posts (up to 10s / 30 MB).
 */

import { assertAllowlistedMediaUrl, LIMITS, X2GifError } from './url.js';

function normalizeFxTwitter(data, postId) {
  if (!data || data.code === 404 || !data.tweet) {
    throw new X2GifError('POST_NOT_FOUND', 'That X post could not be found. It may be deleted or the ID is invalid.');
  }
  if (data.code === 401 || data.code === 403) {
    throw new X2GifError('PRIVATE_POST', 'This post is from a private or restricted account.');
  }

  const tweet = data.tweet;
  const allMedia = Array.isArray(tweet.media?.all)
    ? tweet.media.all
    : Array.isArray(tweet.media?.videos)
      ? tweet.media.videos
      : [];

  if (allMedia.length === 0) {
    throw new X2GifError('NO_ANIMATED_MEDIA', 'This post doesn’t contain any GIF or video.');
  }

  const playable = allMedia.find(
    (item) => (item.type === 'gif' || item.type === 'video') && typeof item.url === 'string'
  );

  if (!playable) {
    throw new X2GifError(
      'NO_ANIMATED_MEDIA',
      'This post only contains photos — paste a post with a GIF or short video.'
    );
  }

  const mp4Url = assertAllowlistedMediaUrl(playable.url);
  const thumbnailUrl = playable.thumbnail_url
    ? safeOptionalThumb(playable.thumbnail_url)
    : null;

  const durationSeconds =
    typeof playable.duration === 'number' && Number.isFinite(playable.duration)
      ? playable.duration
      : null;

  return {
    postId,
    resolver: 'fxtwitter',
    mediaType: playable.type === 'gif' ? 'gif' : 'video',
    mp4Url,
    thumbnailUrl,
    width: Number(playable.width) || null,
    height: Number(playable.height) || null,
    durationSeconds,
    authorHandle: tweet.author?.screen_name || null,
    authorName: tweet.author?.name || null,
    text: tweet.text || '',
  };
}

function normalizeVxTwitter(data, postId) {
  if (!data || data.error) {
    const errText = String(data?.error || '').toLowerCase();
    if (errText.includes('private') || errText.includes('protected') || errText.includes('suspended')) {
      throw new X2GifError('PRIVATE_POST', 'This post is from a private or restricted account.');
    }
    throw new X2GifError('POST_NOT_FOUND', 'That X post could not be found. It may be deleted or the ID is invalid.');
  }

  const extended = Array.isArray(data.media_extended) ? data.media_extended : [];
  if (extended.length === 0) {
    throw new X2GifError('NO_ANIMATED_MEDIA', 'This post doesn’t contain any GIF or video.');
  }

  const playable = extended.find(
    (item) => (item.type === 'gif' || item.type === 'video') && typeof item.url === 'string'
  );

  if (!playable) {
    throw new X2GifError(
      'NO_ANIMATED_MEDIA',
      'This post only contains photos — paste a post with a GIF or short video.'
    );
  }

  const mp4Url = assertAllowlistedMediaUrl(playable.url);
  const thumbnailUrl = playable.thumbnail_url
    ? safeOptionalThumb(playable.thumbnail_url)
    : null;

  const durationSeconds =
    typeof playable.duration_millis === 'number' && playable.duration_millis > 0
      ? playable.duration_millis / 1000
      : null;

  const isGif =
    playable.type === 'gif' ||
    mp4Url.includes('/tweet_video/') ||
    playable.duration_millis === 0;

  return {
    postId,
    resolver: 'vxtwitter',
    mediaType: isGif ? 'gif' : 'video',
    mp4Url,
    thumbnailUrl,
    width: Number(playable.size?.width) || null,
    height: Number(playable.size?.height) || null,
    durationSeconds,
    authorHandle: data.user_screen_name || null,
    authorName: data.user_name || null,
    text: data.text || '',
  };
}

function safeOptionalThumb(url) {
  try {
    return assertAllowlistedMediaUrl(url);
  } catch {
    return null;
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 12_000, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (res.status === 404) {
      throw new X2GifError('POST_NOT_FOUND', 'That X post could not be found. It may be deleted or the ID is invalid.');
    }
    if (res.status === 401 || res.status === 403) {
      throw new X2GifError('PRIVATE_POST', 'This post is from a private or restricted account.');
    }
    if (res.status === 429) {
      throw new X2GifError('RATE_LIMITED', 'Rate limited by resolver. Wait a few seconds and try again.');
    }
    if (!res.ok) {
      throw new X2GifError('MEDIA_UNAVAILABLE', `Resolver HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Resolves media via Primary (fxtwitter) with automatic Fallback (vxtwitter).
 * Also attaches a lazy `resolveFallbackUrl()` helper so MP4 downloads can retry
 * with resolver 2 if resolver 1's CDN URL fails to fetch.
 */
export async function resolveXPostMedia({ username, postId }, signal) {
  const user = encodeURIComponent(username || 'i');
  const id = encodeURIComponent(postId);
  const fxUrl = `https://api.fxtwitter.com/${user}/status/${id}`;
  const vxUrl = `https://api.vxtwitter.com/${user}/status/${id}`;

  let primaryError = null;
  let primaryResult = null;

  try {
    const fxJson = await fetchJsonWithTimeout(fxUrl, 12_000, signal);
    primaryResult = normalizeFxTwitter(fxJson, postId);
  } catch (err) {
    if (signal?.aborted) throw err;
    primaryError = err;
    // Definite content errors (photo-only, private) still double-check fallback only on network/5xx/404
    if (err instanceof X2GifError && (err.code === 'NO_ANIMATED_MEDIA' || err.code === 'PRIVATE_POST')) {
      throw err;
    }
  }

  if (primaryResult) {
    enforceDurationLimit(primaryResult);
    return {
      ...primaryResult,
      getFallbackMp4Url: async () => {
        try {
          const vxJson = await fetchJsonWithTimeout(vxUrl, 10_000);
          return normalizeVxTwitter(vxJson, postId).mp4Url;
        } catch {
          return null;
        }
      },
    };
  }

  // Fallback to vxtwitter
  try {
    const vxJson = await fetchJsonWithTimeout(vxUrl, 12_000, signal);
    const fallbackResult = normalizeVxTwitter(vxJson, postId);
    enforceDurationLimit(fallbackResult);
    return {
      ...fallbackResult,
      getFallbackMp4Url: async () => null,
    };
  } catch (fallbackErr) {
    if (signal?.aborted) throw fallbackErr;
    if (fallbackErr instanceof X2GifError) throw fallbackErr;
    if (primaryError instanceof X2GifError) throw primaryError;
    throw new X2GifError(
      'MEDIA_UNAVAILABLE',
      'Could not reach X media resolvers. Check your connection and try again.'
    );
  }
}

function enforceDurationLimit(result) {
  if (
    typeof result.durationSeconds === 'number' &&
    result.durationSeconds > LIMITS.MAX_SOURCE_DURATION_SECONDS
  ) {
    throw new X2GifError(
      'MEDIA_TOO_LARGE',
      `Clip is ${result.durationSeconds.toFixed(1)}s long — maximum supported length is ${LIMITS.MAX_SOURCE_DURATION_SECONDS}s.`
    );
  }
}

/**
 * Fetches the MP4 blob from primary URL, retrying fallback resolver URL if needed,
 * while strictly enforcing the 30 MB source size cap.
 */
export async function fetchMp4BlobWithFallback(resolved) {
  const candidates = [resolved.mp4Url];

  const tryFetch = async (url) => {
    const safeUrl = assertAllowlistedMediaUrl(url);
    const res = await fetch(safeUrl, { mode: 'cors' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > LIMITS.MAX_SOURCE_SIZE_BYTES) {
      throw new X2GifError('MEDIA_TOO_LARGE', 'Source MP4 exceeds the 30 MB maximum size limit.');
    }

    const blob = await res.blob();
    if (blob.size === 0) throw new Error('Empty media response.');
    if (blob.size > LIMITS.MAX_SOURCE_SIZE_BYTES) {
      throw new X2GifError('MEDIA_TOO_LARGE', 'Source MP4 exceeds the 30 MB maximum size limit.');
    }
    return new Blob([blob], { type: 'video/mp4' });
  };

  for (const url of candidates) {
    try {
      return await tryFetch(url);
    } catch (err) {
      if (err instanceof X2GifError && err.code === 'MEDIA_TOO_LARGE') throw err;
    }
  }

  // Try resolver 2's URL before giving up
  if (typeof resolved.getFallbackMp4Url === 'function') {
    const altUrl = await resolved.getFallbackMp4Url();
    if (altUrl && altUrl !== resolved.mp4Url) {
      try {
        return await tryFetch(altUrl);
      } catch (err) {
        if (err instanceof X2GifError && err.code === 'MEDIA_TOO_LARGE') throw err;
      }
    }
  }

  return null; // Caller falls back to direct download link
}
