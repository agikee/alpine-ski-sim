export async function weatherJson(url) {
  url = new URL(url);
  const key = process.env.OPEN_METEO_API_KEY;
  if (key) { url.hostname = 'customer-api.open-meteo.com'; url.searchParams.set('apikey', key); }
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Weather provider HTTP ${response.status}`);
  return response.json();
}
