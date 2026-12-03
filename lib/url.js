/**
 * Strict X / Twitter URL parser and media host allowlist.
 * Preserved from X2GIF security contract:
 * - Only accepts x.com, www.x.com, twitter.com, www.twitter.com post URLs
 * - Rejects embedded credentials, custom ports, non-status paths, and other platforms
 * - Only allows media URLs from video.twimg.com and pbs.twimg.com over HTTPS
 */

export const ALLOWED_X_HOSTNAMES = new Set([
  'x.com',
  'www.x.com',
  'twitter.com',
  'www.twitter.com',
]);

export const ALLOWED_MEDIA_HOSTNAMES = new Set([
  'video.twimg.com',
  'pbs.twimg.com',
]);

export const LIMITS = Object.freeze({
  MAX_SOURCE_DURATION_SECONDS: 10,
  MAX_SOURCE_SIZE_BYTES: 30 * 1024 * 1024, // 30 MB
  MAX_OUTPUT_GIF_BYTES: 10 * 1024 * 1024,  // 10 MB
});

const USER_STATUS_REGEX =
  /^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,20})(?:\/(?:photo|video)\/\d+)?\/?$/;
const INTERNAL_STATUS_REGEX = /^\/i\/(?:web\/)?status\/(\d{1,20})\/?$/;

export class X2GifError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'X2GifError';
    this.code = code;
  }
}

export function parseXPostUrl(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new X2GifError('INVALID_URL', 'Paste a valid public X (or Twitter) post URL.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new X2GifError('INVALID_URL', 'That doesn’t look like a valid URL. Paste a full https://x.com/... link.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new X2GifError('INVALID_URL', 'Only http(s) X post URLs are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new X2GifError('INVALID_URL', 'URLs with embedded credentials are not allowed.');
  }

  if (parsed.port && parsed.port !== '443' && parsed.port !== '80') {
    throw new X2GifError('INVALID_URL', 'Custom ports are not allowed.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_X_HOSTNAMES.has(hostname)) {
    throw new X2GifError(
      'INVALID_URL',
      'Only x.com and twitter.com post links are supported.'
    );
  }

  const userMatch = USER_STATUS_REGEX.exec(parsed.pathname);
  if (userMatch && userMatch[1] && userMatch[2]) {
    return {
      username: userMatch[1],
      postId: userMatch[2],
      canonicalUrl: `https://x.com/${userMatch[1]}/status/${userMatch[2]}`,
    };
  }

  const internalMatch = INTERNAL_STATUS_REGEX.exec(parsed.pathname);
  if (internalMatch && internalMatch[1]) {
    return {
      username: 'i',
      postId: internalMatch[1],
      canonicalUrl: `https://x.com/i/status/${internalMatch[1]}`,
    };
  }

  throw new X2GifError(
    'INVALID_URL',
    'Link must point to a specific X post (for example, https://x.com/user/status/123456789).'
  );
}

/**
 * Validates that a resolved media URL is strictly HTTPS on an allowlisted X CDN host.
 */
export function assertAllowlistedMediaUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new X2GifError('MEDIA_UNAVAILABLE', 'Resolver returned an invalid media URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new X2GifError('MEDIA_UNAVAILABLE', 'Blocked non-HTTPS media URL.');
  }

  if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
    throw new X2GifError('MEDIA_UNAVAILABLE', 'Blocked unsafe media URL.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_MEDIA_HOSTNAMES.has(host)) {
    throw new X2GifError('MEDIA_UNAVAILABLE', `Blocked non-allowlisted media host (${host}).`);
  }

  return parsed.toString();
}
