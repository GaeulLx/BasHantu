// Bas Hantu — short-TTL response cache for GET endpoints.
//
// Two layers:
// 1. isolate memory (per-isolate Map): absorbs bursts within a warm isolate
// 2. the Workers Cache API (caches.default): shared at the colo, so
//    repeated hits from any cold isolate in the same POP also skip D1
//
// My Bus endpoints change only when the cron runs (every minute), so a
// 30 s TTL is well under the freshness floor. Errors are never cached.
// Responses carry Cache-Control so the browser/CDN respect the same TTL.

const TTL_SEC = 30;
const MAX_ENTRIES = 64;
const memCache = new Map();

/** Cache a GET response by its full URL for ~30 s. */
export async function cached(url, handler, ctx) {
  const key = url;
  const now = Date.now();

  // L1: isolate memory
  const hit = memCache.get(key);
  if (hit && now - hit.ts < TTL_SEC * 1000) {
    return new Response(hit.body, {
      status: hit.status,
      headers: { ...hit.headers, "X-BasHantu-Cache": "mem" },
    });
  }

  // L2: Workers Cache API at the colo (needs the request URL only)
  let cache = null;
  try { cache = caches.default; } catch { /* not a Workers runtime */ }
  if (cache) {
    const cacheKey = new Request(new URL(url).toString());
    try {
      const cachedResp = await cache.match(cacheKey);
      if (cachedResp) {
        const body = await cachedResp.text();
        memCache.set(key, {
          ts: now,
          status: cachedResp.status,
          headers: Object.fromEntries(cachedResp.headers),
          body,
        });
        return new Response(body, {
          status: cachedResp.status,
          headers: { ...Object.fromEntries(cachedResp.headers), "X-BasHantu-Cache": "colo" },
        });
      }
    } catch { /* cache miss or unavailable */ }
  }

  const resp = await handler();

  // only cache successful JSON reads; errors must reach the caller
  if (resp.ok && (resp.headers.get("Content-Type") ?? "").includes("application/json")) {
    const body = await resp.text();
    const headers = {
      ...Object.fromEntries(resp.headers),
      "Cache-Control": `public, max-age=${TTL_SEC}`,
      "X-BasHantu-Cache": "miss",
    };
    memCache.set(key, { ts: now, status: resp.status, headers, body });
    if (memCache.size > MAX_ENTRIES) {
      memCache.delete(memCache.keys().next().value);
    }
    const fresh = new Response(body, { status: resp.status, headers });
    if (cache) {
      try {
        const cacheKey = new Request(new URL(url).toString());
        // waitUntil keeps the colo write alive after the response returns
        (ctx?.waitUntil ?? ((p) => p))(cache.put(cacheKey, fresh.clone()));
      } catch { /* colo cache unavailable */ }
    }
    return fresh;
  }
  return resp;
}

/** Test hook: clear the in-memory layer. */
export function clearHttpCache() {
  memCache.clear();
}
