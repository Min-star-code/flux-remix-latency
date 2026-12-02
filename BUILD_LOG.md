# Build log

Design decisions and problems, in the order they happened (2026-12-01). Written so I can explain
*what was decided, why, and what went wrong*.

**Roles.** I (the project owner) set the goal: measure, with real numbers, how fast a small
"remix" image service can be on a hosted fast diffusion model, and what parallelism and caching
change. I chose the model provider and reviewed the design choices below, which were proposed by
Claude Code. The code, tests and benchmark script were written with Claude Code. Every number in
`README.md` and `results/` comes from the benchmark script's own timers on a real run.

---

### D1. Provider: Cloudflare Workers AI, FLUX.1 [schnell]
Options were Cloudflare Workers AI (free 10,000 neurons/day, no card), fal.ai (paid, ~$0.003/image)
and Together AI (trial credit). I chose Cloudflare because the free tier is enough for the whole
benchmark. Cost from Cloudflare's pricing page: 4.8 neurons per 512×512 tile + 9.6 per step, so a
1024×1024 image at 4 steps is about 58 neurons → about 170 images/day. The benchmark was sized to
~92 images so it fits in one day with room for retries.
Limit: the public input schema only has `prompt` and `steps` (max 8); no width/height or seed, so
images are always 1024×1024 and not reproducible by seed.

### D2. The service depends on an `ImageProvider` interface, not on Cloudflare
`CloudflareFluxProvider` and a `FakeProvider` both implement `generate(prompt) → {base64, ms}`.
Why: the tests run offline in under a second with controllable fake latency and failures, and
another model host could be swapped in without touching the remix logic.

### D3. Remix variants are fixed style suffixes, not LLM rewrites
`remixPrompts("a fox", 4)` → the prompt plus 4 fixed styles (cinematic photo, watercolor, …).
Why: an LLM rewriter would add its own latency to every request, and its output changes each time,
so identical remix requests would never hit the cache. Trade-off: less creative variety.
Prompts are whitespace-normalized so "a  fox " and "a fox" share cache entries.

### D4. Parallelism with a concurrency cap, not unbounded `Promise.all`
A small FIFO limiter (`src/limit.ts`) caps upstream calls (1 = sequential baseline, 4 = the
parallel setting). Why: unbounded fan-out under load would hit the provider's rate limit
(720 requests/min for text-to-image) and turn a latency win into 429 errors.

### D5. Cache = LRU with TTL + single-flight
Cache key = sha256(model, steps, prompt). LRU (500 entries, 1 h TTL) keeps memory bounded.
Single-flight: if the same image is already being generated, a second request waits for that
call instead of paying for another one. Failures are never cached.
Why: on a consumer app many people remix the same trending prompts; repeated work is pure cost.

### D6. Partial failure: one failed variant does not fail the remix
Each variant is settled separately; a failed one is returned as `{ok:false, error}` and the rest
are still shown. 429 and 5xx are marked retryable; there is a 30 s timeout per call (60 s in the
benchmark). No automatic retry yet (see "Not done").

### D7. Stream results as NDJSON so the first image shows early
`POST /api/remix` writes one JSON line per finished image, then a `done` line. The React page reads
the stream and shows each image as soon as it lands. "Time to first image" is measured separately
from "all images ready" because that is what a user feels.

### D8. Benchmark design
- Sequential vs parallel: 5 different prompts × remix of 4, both modes per prompt, alternating
  which mode runs first so drift over time does not favour one side. Cache off.
- Cache off vs on: the same 20-request trace (remix of 2) over 6 prompts with popular prompts
  repeated. **The trace is synthetic**, so its cache hit rate describes this trace, not real users.
- Percentiles use nearest rank. With n = 5 per mode, p95 is effectively the maximum; the README
  says so rather than presenting it as a stable tail estimate.

---

## Problems

### P1. Vitest found no tests
`vite.config.ts` sets `root: "web"` for the React page, and Vitest inherited it.
Fix: a separate `vitest.config.ts` with `root: "."`.

### P2. First real call returned 401 "Authentication error"
The API token in `.env` was not accepted. The owner fixed the token in `.env`; the smoke test then returned a 1024×1024 JPEG in 2.28 s. The token value was
never printed or logged.

---

## Not done (do not claim)
No CDN, S3, Convex, fine-tuning, model hosting, image-quality evaluation, LLM prompt rewriting,
automatic retries, or load testing with many concurrent users. The service runs locally; it is
not deployed.

### P3. "Upstream latency" p95 was inflated by queueing (found after the real run)
The first results table said one image took p50 2.24 s / **p95 7.31 s**. The p95 looked wrong:
no parallel remix took more than 4.0 s in total. Cause: the benchmark recorded each variant's
end-to-end time (`v.ms`), and in the sequential runs (1 slot, 4 variants) the 4th variant's time
includes waiting for the 3 before it. So those 20 values were queue + model time, not model time.
Fix: variants now carry `upstreamMs` (the provider call only), the benchmark records that, and a
test checks that `ms` includes queueing while `upstreamMs` does not. The real run was not repeated
(it would exceed the free daily quota); instead `scripts/fix_upstream_stats.ts` drops the 20
sequential-mode values from the saved raw timings and recomputes from the 72 calls that never
queued: **p50 2.05 s, p95 3.90 s**. The script checks that each dropped block's maximum equals
that prompt's recorded sequential total, so the right values were dropped. Other rows were
unaffected (they are end-to-end by design).

### P4. `npm start` exited silently
The "run only when executed directly" check compared `import.meta.url` with
`` `file://${process.argv[1]}` ``. The project path contains a space ("Waterloo Work"), which
`import.meta.url` encodes as `%20`, so the check was false and the server never started.
Fix: compare with `pathToFileURL(process.argv[1]).href`.
