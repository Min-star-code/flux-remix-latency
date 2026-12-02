# Benchmark results (2026-12-02T04:04:22.055Z)

Model `@cf/black-forest-labs/flux-1-schnell`, 4 steps, called from a laptop in Waterloo, ON over home Wi-Fi.
92 real images generated; 0 errors.

| Measurement | n | p50 | p95 |
|---|---|---|---|
| One image, model call only (no queueing; corrected, see BUILD_LOG P3) | 72 | 2.05 s | 3.90 s |
| Remix x4, sequential: all 4 ready | 5 | 7.47 s | 9.09 s |
| Remix x4, parallel (4 at once): all 4 ready | 5 | 3.43 s | 4.01 s |
| Remix x4, sequential: first image | 5 | 2.15 s | 2.50 s |
| Remix x4, parallel: first image | 5 | 1.49 s | 1.87 s |
| Trace (20 remix x2 requests, 6 prompts), cache off | 20 | 2.52 s | 3.90 s |
| Same trace, cache on | 20 | 0.00 s | 2.76 s |

Upstream calls for the trace: cache off 40, cache on 12 (28 cache hits).
Raw timings: `results/bench-2026-12-02T04-04-22-055Z.json`.


Correction (BUILD_LOG P3): the first version of this table had "One image, upstream call | 92 | 2.24 s | 7.31 s". That row wrongly included time the sequential runs spent waiting for earlier variants. `scripts/fix_upstream_stats.ts` recomputed it from the 72 calls that never queued. The other rows were not affected.
