# طبقة الاعتمادية (Reliability layer) — موقع السلطان

Everything here runs on free plans. Nothing in this folder is used by the site at runtime.

| Piece | What it is | Where |
|---|---|---|
| Edge cache | Cloudflare Worker `sultan-api` — `/catalog` (5-min edge cache), `/img/*` (1-year cache), `/purge` | https://sultan-api.laila-dawry.workers.dev |
| Source of the worker | `reliability/sultan-api.js` | this repo |
| Health check | `GET /health` — one small Supabase read, used by the uptime monitor (max every 30 min) | worker |
| Usage meter | `meter.html` — Arabic page, refreshes every minute | /meter.html |
| Usage counters | Supabase `usage_daily`, `usage_alerts` tables + `bump_usage`, `usage_month`, `claim_usage_alert` functions | Supabase project hywqqnpqnajyqxktzbog |
| Alerts | Worker cron hourly: Telegram at 70 / 85 / 95 % of the monthly visit cap; uptime webhook `/tg-alert?key=…` | worker |
| Backups | GitHub Action in the private repo `alsultan-backup` — daily 02:30 Cairo, 45-day retention | that repo |

## Deploying the worker again
```bash
curl -X PUT "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/scripts/sultan-api" \
  -H "Authorization: Bearer $CF_TOKEN" \
  -F 'metadata={"main_module":"sultan-api.js","compatibility_date":"2026-12-21","bindings":[{"type":"plain_text","name":"VISITS_CAP","text":"250000"}]};type=application/json' \
  -F 'sultan-api.js=@reliability/sultan-api.js;type=application/javascript+module'
```
Secrets on the worker: `TG_TOKEN`, `TG_CHAT`, `ALERT_KEY`.

## Rules
- Orders and the admin page never go through the worker: they talk to Supabase directly.
- The catalog cache is purged by `admin.html` after every save/delete, so a price change shows immediately.
- The worker never writes to `products`; product content belongs to Mahmoud (the shop's brother).
