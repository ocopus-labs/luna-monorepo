# API load tests (k6)

How many concurrent users one API deployment can serve, and where it breaks.
Results and the bug list from the first run: `docs/benchmarks/2026-10-10-api-load-benchmark.md`.

| File | What |
|---|---|
| `seed.mjs` | Creates N synthetic restaurants (owner, menu of 12 items, 20 tables, QR ordering on) and writes `fixtures.json`. |
| `capacity.js` | Peak-hour user model. 8 users per restaurant: 2 tills, 1 KDS, 1 manager, 4 QR guests, with real think times. Answers "how many users". |
| `throughput.js` | Open-model fixed request rate of the production mix. Answers "how many requests/s before it saturates". |
| `sockets.js` | N screens hold a Socket.IO `/orders` connection while orders are placed; measures join success and order → screen latency. |
| `run-capacity.sh` | Steps `capacity.js` through user levels and samples API/Postgres CPU (`sample.ps1`, Windows) into `results/`. |
| `retail-prep.mjs` + `retail.js` | RX-41 pilot readiness: 16 tills across the 8 Trendz stores (scan, quote, instant sale with schemes, line discounts, salesperson, on account, mixed tenders), Brand HQ reads, DC GRNs and transfers, and variant price edits, on the retail demo topped up to 20k variants (`seed:retail-demo --variants=20000`). pos_test only, opt-in. Results: `docs/benchmarks/2026-10-27-retail-pilot-load.md`. |
| `qcount.cjs` | Preload (`node -r ./test/load/qcount.cjs …`) that counts pg queries per request route, with a histogram and, with `QLOG=1`, SQL samples, at `GET /__qstats` (`?reset=1`). Work after the response (listeners, queue workers) is reported as background. Bench processes only. |

## Never against a real database

The seeder marks users email-verified straight in `DATABASE_URL` and refuses to run unless the URL contains `bench` or is the agents' throwaway `pos_test`. Use a throwaway database and Redis index:

```bash
# from apps/api, one-time
createdb pos_bench
DATABASE_URL=postgres://…/pos_bench pnpm exec prisma7 db push   # migrate deploy can't build a fresh DB yet (see the report)
pnpm turbo run build --filter=api...
```

`.env.bench` is a copy of `.env` with these overrides (it is gitignored):

```
PORT=3100
NODE_ENV=production
DATABASE_URL=postgres://postgres:…@localhost:5432/pos_bench
REDIS_URL=redis://localhost:6379/5        # own Redis DB: queues, throttles, cache stay separate
AUTH_BASE_URL=http://localhost:3100
CUSTOMER_AUTH_BASE_URL=http://localhost:3100
FRONTEND_URL=http://localhost:5173
TRUST_PROXY=1                             # k6 sends X-Forwarded-For: one IP per restaurant, one per guest
RESEND_API_KEY=re_bench_dummy_not_real    # required in production mode…
RESEND_BASE_URL=http://127.0.0.1:9        # …but never actually sends
DODO_API_KEY= / CLOUDINARY_*= / AI keys=  # blank: no outbound side effects
BLIND_INDEX_KEY=<random 64 hex>
```

## Run

```bash
node --env-file=.env.bench dist/main                                   # API on :3100
node --env-file=.env.bench test/load/seed.mjs --businesses 400          # 8 users each → 3200 users
k6 run -e USERS=640 test/load/capacity.js                              # one level
bash test/load/run-capacity.sh 160 320 640 1000 1500 2000              # step run → results/capacity-steps.jsonl
k6 run -e RATE=250 -e DURATION=60s test/load/throughput.js
k6 run -e SOCKETS=1000 -e ORDER_RATE=10 test/load/sockets.js
```

Several instances, as behind a load balancer: start each with its own `PORT` (and `AUTH_BASE_URL`), then pass `BASES=http://localhost:3101,http://localhost:3102,…` to k6 (VUs stick to one instance each) and `API_PORT=3101,3102,…` to `run-capacity.sh`.

Knobs: `PACE` scales every think time (`0.5` = twice as busy), `RAMP`/`HOLD` set stage lengths, `OUT=results/x.json` writes a compact per-endpoint summary.

## Reading the numbers

The pass bar is the script thresholds: errors < 1 %, staff p95 < 500 ms, guest p95 < 800 ms. `throttled_429` counts per-IP rate-limit hits. A payment 429 that succeeds on retry is not an error, because the POS retries too. When k6 shares the machine with the API, the CPU it uses comes out of the API's budget, so numbers from a dedicated server will be somewhat better.
