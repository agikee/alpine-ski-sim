/** Public forecast delivery and the legacy Open-Meteo proxy. */

export interface Env {
  /** Optional commercial Open-Meteo API key (uses customer-api.open-meteo.com when set). */
  OPEN_METEO_API_KEY?: string;
  /** Allowed CORS origin (defaults to '*' for public web deployments). */
  ALLOWED_ORIGIN?: string;
  /** Non-Worker HTTPS origin serving the published forecast files. */
  FORECAST_ORIGIN?: string;
}

const ALLOWED_PARAMS = new Set([
  'latitude',
  'longitude',
  'elevation',
  'current',
  'hourly',
  'past_days',
  'forecast_days',
  'timezone',
]);

const EDGE_TTL_SEC = 900; // 15 minutes
const SWR_SEC = 1800; // 30 minutes stale-while-revalidate

function corsHeaders(origin: string): HeadersInit {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

export function buildCanonicalUpstreamUrl(reqUrl: URL, apiKey?: string): URL {
  const host = apiKey ? 'https://customer-api.open-meteo.com' : 'https://api.open-meteo.com';
  const upstream = new URL('/v1/forecast', host);

  // Sort allowlisted parameters so cache keys normalize identically across clients
  const entries: Array<[string, string]> = [];
  for (const [key, value] of reqUrl.searchParams.entries()) {
    if (ALLOWED_PARAMS.has(key) && value.length <= 1024) {
      entries.push([key, value]);
    }
  }
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  for (const [k, v] of entries) {
    upstream.searchParams.set(k, v);
  }
  if (apiKey) {
    upstream.searchParams.set('apikey', apiKey);
  }
  return upstream;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response> {
    const allowOrigin = env.ALLOWED_ORIGIN || '*';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(allowOrigin) });
    }
    const reqUrl = new URL(request.url);
    if (reqUrl.pathname.startsWith('/forecasts/') || reqUrl.pathname === '/api/forecast-pilot') {
      if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
      const file = /^\/forecasts\/[a-z0-9-]+\/(latest|[a-f0-9]{24})\.json$/.exec(reqUrl.pathname);
      if (!file && !/^\/forecasts\/weather\/[a-z0-9-]+\.json$/.test(reqUrl.pathname) && reqUrl.pathname !== '/api/forecast-pilot') {
        return new Response(null, { status: 404 });
      }
      if (!env.FORECAST_ORIGIN) return new Response('Forecast origin unavailable', { status: 503 });
      const origin = new URL(env.FORECAST_ORIGIN);
      if (origin.protocol !== 'https:' || origin.host === reqUrl.host) return new Response(null, { status: 503 });
      const ttl = file && file[1] !== 'latest' ? 31536000 : 60;
      const options: RequestInit & { cf: { cacheEverything: boolean; cacheTtlByStatus: Record<string, number> } } = {
        method: request.method, cf: { cacheEverything: true, cacheTtlByStatus: { '200': ttl, '400-599': -1 } },
      };
      // Use one origin cache key per artifact even when visitors vary the query string.
      const response = await fetch(new URL(reqUrl.pathname, origin.origin), options);
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', allowOrigin);
      return new Response(response.body, { status: response.status, headers });
    }
    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405, headers: corsHeaders(allowOrigin) });
    }

    if (reqUrl.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'alpineski-weather-proxy' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...corsHeaders(allowOrigin) },
      });
    }
    if (reqUrl.pathname !== '/v1/forecast') {
      return new Response('Not Found', { status: 404, headers: corsHeaders(allowOrigin) });
    }
    if (!reqUrl.searchParams.has('latitude') || !reqUrl.searchParams.has('longitude')) {
      return new Response('Missing latitude/longitude', { status: 400, headers: corsHeaders(allowOrigin) });
    }

    // Build cache key WITHOUT secret API key
    const cacheKeyUrl = buildCanonicalUpstreamUrl(reqUrl, undefined);
    const cacheKey = new Request(cacheKeyUrl.toString(), { method: 'GET' });
    const cache = (caches as unknown as { default: Cache }).default;

    const cached = await cache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set('X-Cache', 'HIT');
      hitHeaders.set('Access-Control-Allow-Origin', allowOrigin);
      return new Response(cached.body, { status: cached.status, headers: hitHeaders });
    }

    const upstreamUrl = buildCanonicalUpstreamUrl(reqUrl, env.OPEN_METEO_API_KEY);
    const upstreamRes = await fetch(upstreamUrl.toString(), {
      headers: { Accept: 'application/json', 'User-Agent': 'AlpineSki3D-WeatherProxy/1.0' },
    });

    const body = await upstreamRes.text();
    const resHeaders = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(allowOrigin),
      'X-Cache': 'MISS',
    });

    if (upstreamRes.ok) {
      resHeaders.set('Cache-Control', `public, max-age=${EDGE_TTL_SEC}, s-maxage=${EDGE_TTL_SEC}, stale-while-revalidate=${SWR_SEC}`);
      const responseToCache = new Response(body, { status: 200, headers: resHeaders });
      ctx.waitUntil(cache.put(cacheKey, responseToCache.clone()));
      return responseToCache;
    }

    resHeaders.set('Cache-Control', 'no-store');
    return new Response(body, { status: upstreamRes.status, headers: resHeaders });
  },
};
