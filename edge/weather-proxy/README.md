# Alpine forecast edge delivery

Route `/forecasts/*` and `/api/forecast-pilot` on the app hostname to this Worker. Configure `FORECAST_ORIGIN` as the HTTPS address of the publication service on a separate hostname. Use Cloudflare's regular fetch cache for these reads. Latest records are cached for 60 seconds and versioned archives for one year. The Worker does not fetch weather on a publication cache miss. The request goes to the stored file at the origin.

The older `/v1/forecast` route is available for explicit Open-Meteo proxy clients. The simulator reads published files directly. The legacy route's Cache API entries are local to each data center. See [Cloudflare cache behavior](https://developers.cloudflare.com/workers/runtime-apis/cache/).

Run `npx wrangler deploy --config edge/weather-proxy/wrangler.toml --var FORECAST_ORIGIN:https://your-origin.example` with your own account and origin. Configure the public read routes and keep feedback POSTs directed to the write service. See the [publication and resort onboarding guide](../../docs/forecast-delivery.md).
