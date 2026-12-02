# Remix latency: a small FLUX.1 schnell image service, measured

A TypeScript / Node.js service that takes one prompt, makes N style variants ("remix"), and
generates them with a hosted fast diffusion model (**FLUX.1 [schnell]** on Cloudflare Workers AI).
A small React page streams each image as soon as it is ready.

The point of the project is the measurement: **real p50 / p95 latency** for one image, for a
4-image remix done sequentially vs in parallel, and for a repeated-prompt trace with the cache off
vs on.

![Remix page: one prompt, 4 styles, first image 1.87 s, all 4 in 2.91 s](docs/demo.png)

## Results

Run on 2026-12-02 (UTC) from a laptop in Waterloo, ON over home Wi-Fi. 92 real images,
1024×1024, 4 steps, **0 errors**. Raw timings: `results/bench-2026-12-02T04-04-22-055Z.json`.

| Measurement | n | p50 | p95 |
|---|---|---|---|
| One image, model call only | 72 | 2.05 s | 3.90 s |
| Remix ×4, **sequential**: all 4 ready | 5 | 7.47 s | 9.09 s |
| Remix ×4, **parallel** (4 at once): all 4 ready | 5 | **3.43 s** | **4.01 s** |
| Remix ×4, sequential: first image | 5 | 2.15 s | 2.50 s |
| Remix ×4, parallel: first image | 5 | 1.49 s | 1.87 s |
| Trace of 20 remix ×2 requests, **cache off** | 20 | 2.52 s | 3.90 s |
| Same trace, **cache on** | 20 | < 1 ms | 2.76 s |

- **Parallel vs sequential:** a 4-image remix went from 7.47 s to 3.43 s at p50 (2.2× faster)
  and from 9.09 s to 4.01 s at p95. The first image also arrives earlier in parallel (1.49 s vs
  2.15 s) because it is the fastest of 4 calls instead of simply the first one.
- **Cache:** on the same trace, upstream model calls dropped from **40 to 12** (28 cache hits);
  14 of 20 requests were served entirely from cache in under 1 ms, so mean request time went from
  2.62 s to 0.73 s. The p95 (2.76 s) is still a cache miss, so the cache does not help the tail.
- **Caveats:** n = 5 per remix mode, so p95 there is effectively the maximum. The trace is
  synthetic (6 prompts, popular ones repeated); its hit rate describes this trace, not real users.
  The "one image" row was corrected after the run; see `BUILD_LOG.md` P3.

## How it works

```
POST /api/remix {prompt, n}
  → remixPrompts(): prompt + n fixed style suffixes (deterministic, so repeats hit the cache)
  → for each variant: LRU cache (sha256 of model|steps|prompt, 1 h TTL)
                      → single-flight (identical in-flight requests share one call)
                      → concurrency limiter (max 4 upstream calls)
                      → CloudflareFluxProvider (30 s timeout; 429/5xx marked retryable)
  ← NDJSON stream: one line per finished image, then {type:"done", firstMs, totalMs}
GET /api/stats → p50/p95 of recent upstream and request latency, cache hits/misses
```

| File | What it does |
|---|---|
| `src/provider.ts` | `ImageProvider` interface, Cloudflare client, fake provider for tests |
| `src/variants.ts` | prompt → N variant prompts |
| `src/cache.ts` | LRU + TTL cache, single-flight |
| `src/limit.ts` | FIFO concurrency limiter |
| `src/remix.ts` | the service: cache → single-flight → limiter → provider; partial failures |
| `src/server.ts` | Node `http` server, NDJSON streaming, input validation, static page |
| `web/main.tsx` | React page that reads the stream and shows per-image latency |
| `scripts/bench.ts` | the benchmark that produced the table |

## Run it

Requires Node 22. Create a Cloudflare account, then in the dashboard go to
AI → Workers AI → Use REST API to get an Account ID and a Workers AI API token.

```bash
npm install
cp .env.example .env        # fill in CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN
npm test                    # 29 Vitest tests, offline (fake provider)
npm run smoke               # 1 real image → results/images/
npm run web:build && npm start   # http://localhost:8787
npm run bench               # ~92 images, ~5,300 of the 10,000 free daily neurons
```

`FAKE_PROVIDER=1 npm start` runs the page without a key.

## Tests

29 Vitest tests: percentile math, variant generation, LRU eviction and TTL, single-flight sharing
(and not caching failures), the limiter's cap and FIFO order, sequential vs parallel timing with
a fake provider, cache hits, partial failures, the Cloudflare request/response shape and error
handling (mocked `fetch`), and the HTTP API (NDJSON stream, 400/404).

## Not done

No CDN, object storage, database, fine-tuning, self-hosted model, image-quality evaluation,
automatic retries, or many-user load test. Runs locally; not deployed.

## How it was built

I chose the provider and reviewed the design; the code was written with Claude Code.
Design decisions and bugs are in [`BUILD_LOG.md`](BUILD_LOG.md).
