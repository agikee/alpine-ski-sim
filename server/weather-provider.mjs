export class WeatherRateLimit extends Error {
  constructor(retryAtMs) {
    super('Weather provider HTTP 429. Retry at ' + new Date(retryAtMs).toISOString());
    this.retryAtMs = retryAtMs;
  }
}

export function weatherResponseError(response, now = Date.now()) {
  if (response.status !== 429) return new Error('Weather provider HTTP ' + response.status);
  const retry = response.headers.get('retry-after')?.trim();
  const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : undefined;
  const retryAt = seconds === undefined ? Date.parse(retry) : now + seconds * 1000;
  const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
  const future = [retryAt, reset].filter(ms => Number.isSafeInteger(ms) && ms > now && ms <= 8640000000000000);
  return new WeatherRateLimit(future.length ? Math.max(...future) : now + 15 * 60_000);
}

export async function weatherJson(url, { onResponse } = {}) {
  url = new URL(url);
  const key = process.env.OPEN_METEO_API_KEY;
  if (key) { url.hostname = 'customer-api.open-meteo.com'; url.searchParams.set('apikey', key); }
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  onResponse?.(response);
  if (!response.ok) throw weatherResponseError(response);
  return response.json();
}
