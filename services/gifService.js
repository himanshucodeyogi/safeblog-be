/**
 * Real (online) GIF search.
 *
 * Users expect a real GIF search like every other messenger has, so the app
 * has no bundled pack at all — every GIF comes from here. Giphy and Tenor
 * both require an API key, so the lookup goes through this service:
 *
 *   1. Set ONE of these secrets (Whichever you prefer — Giphy wins if both
 *      are set). Both have a free tier.
 *
 *        GIPHY_API_KEY  = https://developers.giphy.com/dashboard/
 *        TENOR_API_KEY  = https://developers.google.com/tenor/guides/quickstart
 *
 *   2. Cloudflare:  npx wrangler secret put GIPHY_API_KEY
 *      Vercel/Node: add it to .env
 *
 * When no key is configured the endpoint answers `{ enabled: false }` and the
 * picker says so instead of failing.
 *
 * Results are cached in memory for 5 minutes (per query, limit and offset) so
 * scrolling the picker back and forth never re-hits the provider, and providers
 * are called with a `rating=pg-13` filter so nothing explicit can be returned.
 */

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_LIMIT = 48;
const cache = new Map(); // "provider:query:limit" -> { at, value }

/** Which provider (and key) is configured, or null when none is. */
function activeProvider() {
  const giphy = (process.env.GIPHY_API_KEY || '').trim();
  if (giphy) return { kind: 'giphy', key: giphy };
  const tenor = (process.env.TENOR_API_KEY || '').trim();
  if (tenor) return { kind: 'tenor', key: tenor };
  return null;
}

function providerKind() {
  return activeProvider()?.kind || null;
}

async function fetchJson(url) {
  const controller = new AbortController();
  // A hung provider must never block the picker for long.
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'SafeBlogChat/1.0', Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`gif provider answered ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}

function fromGiphy(json, limit) {
  const data = Array.isArray(json?.data) ? json.data : [];
  const items = [];
  for (const gif of data) {
    // fixed_height_small is the light thumbnail; original is the full file.
    const images = gif?.images || {};
    const preview = images.fixed_height_small?.url || images.fixed_height?.url || images.downsized?.url;
    const url = images.original?.url || images.downsized?.url || images.fixed_height?.url;
    if (!url) continue;
    const source = images.original || images.downsized || {};
    items.push({
      id: String(gif.id || url),
      title: String(gif.title || '').trim(),
      preview: preview || url,
      url,
      width: toInt(source.width, 0),
      height: toInt(source.height, 0),
    });
    if (items.length >= limit) break;
  }
  return items;
}

function fromTenor(json, limit) {
  const results = Array.isArray(json?.results) ? json.results : [];
  const items = [];
  for (const gif of results) {
    const media = Array.isArray(gif?.media) ? gif.media : [];
    const tiny = media.find((m) => m?.tinygif?.url)?.tinygif;
    const full = media.find((m) => m?.gif?.url)?.gif ||
        media.find((m) => m?.mediumgif?.url)?.mediumgif ||
        tiny;
    if (!full?.url) continue;
    items.push({
      id: String(gif.id || full.url),
      title: String(gif.title || '').trim(),
      preview: tiny?.url || full.url,
      url: full.url,
      width: toInt(full.dims?.[0], 0),
      height: toInt(full.dims?.[1], 0),
    });
    if (items.length >= limit) break;
  }
  return items;
}

/**
 * Search real GIFs. `offset` pages through the provider's catalogue so the
 * picker can append more GIFs while scrolling (infinite scroll).
 * @returns {Promise<{enabled:boolean, provider:string|null, items:Array,
 *                    nextOffset:number|null, error?:string}>}
 */
async function searchGifs(rawQuery, rawLimit, rawOffset) {
  const provider = activeProvider();
  if (!provider) {
    return { enabled: false, provider: null, items: [], nextOffset: null };
  }

  const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  const limit = Math.max(1, Math.min(toInt(rawLimit, 24), MAX_LIMIT));
  const offset = Math.max(0, toInt(rawOffset, 0));
  const cacheKey = `${provider.kind}:${query.toLowerCase()}:${limit}:${offset}`;

  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }

  let url;
  if (provider.kind === 'giphy') {
    const endpoint = query ? 'search' : 'trending';
    url =
      `https://api.giphy.com/v1/gifs/${endpoint}?api_key=${encodeURIComponent(provider.key)}` +
      `&limit=${limit}&rating=pg-13&offset=${offset}` +
      (query ? `&q=${encodeURIComponent(query)}` : '');
  } else {
    url =
      `https://tenor.googleapis.com/v2/search?key=${encodeURIComponent(provider.key)}` +
      `&limit=${limit}&media_filter=minimal&pos=${offset}` +
      (query ? `&q=${encodeURIComponent(query)}` : '');
  }

  // Fetch first, cache afterwards — a failed lookup is retried next time.
  const json = await fetchJson(url);
  const value = {
    enabled: true,
    provider: provider.kind,
    items: provider.kind === 'giphy' ? fromGiphy(json, limit) : fromTenor(json, limit),
    nextOffset: nextOffset(provider.kind, json, limit),
  };

  cache.set(cacheKey, { at: Date.now(), value });
  if (cache.size > 200) cache.clear();
  return value;
}

/**
 * Where the next page starts, or null when the catalogue is exhausted.
 * Giphy reports the running offset (`pagination.offset + count`) against its
 * `total_count`; Tenor hands back the next `pos` directly.
 */
function nextOffset(kind, json, limit) {
  if (kind === 'giphy') {
    const page = json?.pagination || {};
    const count = Number(page.count) || 0;
    const current = Number(page.offset) || 0;
    const total = Number(page.total_count) || 0;
    if (count === 0) return null;
    const next = current + count;
    return next < total ? next : null;
  }
  const pos = Number(json?.next);
  return Number.isFinite(pos) && pos > 0 ? pos : null;
}

module.exports = { searchGifs, providerKind, activeProvider };