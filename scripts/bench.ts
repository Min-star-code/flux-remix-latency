// Real latency benchmark against Cloudflare Workers AI FLUX.1 schnell.
// Budget: about 92 upstream images (~5,300 of the 10,000 free daily neurons).
//
//   B. Remix of 4 variants, 5 different prompts each way, interleaved:
//        sequential (concurrency 1)  vs  parallel (concurrency 4); cache off.
//   C. Replay of 20 remix requests (n=2) over 6 prompts, where popular prompts repeat
//      (a synthetic "trending prompts" trace): cache off vs cache on.
//
// Every number written to results/ comes from this script's own timers.
import { mkdirSync, writeFileSync } from "node:fs";
import { RemixService, type RemixResult } from "../src/remix.js";
import { summarize, type Summary } from "../src/stats.js";
import { realProvider } from "./common.js";

const provider = realProvider();
const startedAt = new Date().toISOString();
const upstreamMs: number[] = [];
const errors: string[] = [];

function track(r: RemixResult) {
  for (const v of r.variants) {
    if (!v.ok) errors.push(`${v.prompt}: ${v.error}`);
    else if (v.upstreamMs !== undefined) upstreamMs.push(v.upstreamMs); // model call only, no queueing
  }
  return r;
}
const fmt = (s: Summary) => `${(s.p50 / 1000).toFixed(2)} s | ${(s.p95 / 1000).toFixed(2)} s`;

// ---------- B: sequential vs parallel ----------
const remixPromptsB = [
  "a corgi astronaut floating above the moon",
  "a tiny cafe on a rainy street in Toronto",
  "a dragon made of origami paper",
  "a lighthouse on a cliff during a thunderstorm",
  "a robot watering plants in a greenhouse",
];
const seq = { total: [] as number[], first: [] as number[] };
const par = { total: [] as number[], first: [] as number[] };
for (const [i, prompt] of remixPromptsB.entries()) {
  // Alternate which mode goes first so time-of-run drift does not favour one side.
  const order = i % 2 === 0 ? (["seq", "par"] as const) : (["par", "seq"] as const);
  for (const mode of order) {
    const svc = new RemixService(provider, { concurrency: mode === "seq" ? 1 : 4, cache: false });
    const r = track(await svc.remix(`${prompt} (${mode})`, 4));
    const bucket = mode === "seq" ? seq : par;
    bucket.total.push(r.totalMs);
    bucket.first.push(r.firstMs);
    console.log(`B ${mode} #${i + 1}: first ${r.firstMs.toFixed(0)} ms, all 4 ${r.totalMs.toFixed(0)} ms`);
  }
}

// ---------- C: cache off vs on, replaying the same trace ----------
const trending = [
  "a cat wearing a samurai helmet",
  "a cozy cabin in a snowy forest",
  "a neon koi fish swimming through the sky",
  "a vintage car on a desert highway",
  "a giant strawberry house",
  "a fox in a business suit",
];
// 20 requests: prompt 0 x6, 1 x5, 2 x4, 3 x2, 4 x2, 5 x1, in a fixed shuffled order.
const trace = [0, 1, 0, 2, 1, 0, 3, 2, 0, 1, 4, 0, 2, 5, 1, 3, 0, 4, 2, 1].map((k) => trending[k]);
async function replay(cache: boolean) {
  const svc = new RemixService(provider, { concurrency: 4, cache });
  const total: number[] = [];
  for (const prompt of trace) {
    const r = track(await svc.remix(prompt, 2));
    total.push(r.totalMs);
  }
  return { total, stats: svc.stats() };
}
const off = await replay(false);
console.log(`C cache off: ${off.stats.upstreamCalls} upstream calls`);
const on = await replay(true);
console.log(`C cache on: ${on.stats.upstreamCalls} upstream calls, ${on.stats.cacheHits} hits`);

// ---------- write results ----------
const result = {
  startedAt,
  finishedAt: new Date().toISOString(),
  model: provider.model,
  steps: 4,
  upstreamImages: upstreamMs.length,
  errors,
  upstream: summarize(upstreamMs),
  remix4: {
    sequential: { all: summarize(seq.total), first: summarize(seq.first) },
    parallel: { all: summarize(par.total), first: summarize(par.first) },
  },
  trace: {
    requests: trace.length,
    uniquePrompts: new Set(trace).size,
    cacheOff: { request: summarize(off.total), upstreamCalls: off.stats.upstreamCalls },
    cacheOn: { request: summarize(on.total), upstreamCalls: on.stats.upstreamCalls, hits: on.stats.cacheHits, misses: on.stats.cacheMisses },
  },
  raw: { upstreamMs, seq, par, traceOff: off.total, traceOn: on.total },
};
mkdirSync("results", { recursive: true });
const stamp = startedAt.replace(/[:.]/g, "-");
writeFileSync(`results/bench-${stamp}.json`, JSON.stringify(result, null, 2));

const R = result;
const md = `# Benchmark results (${R.startedAt})

Model \`${R.model}\`, ${R.steps} steps, called from a laptop in Waterloo, ON over home Wi-Fi.
${R.upstreamImages} real images generated; ${R.errors.length} errors.

| Measurement | n | p50 | p95 |
|---|---|---|---|
| One image, upstream call | ${R.upstream.n} | ${fmt(R.upstream)} |
| Remix x4, sequential: all 4 ready | ${R.remix4.sequential.all.n} | ${fmt(R.remix4.sequential.all)} |
| Remix x4, parallel (4 at once): all 4 ready | ${R.remix4.parallel.all.n} | ${fmt(R.remix4.parallel.all)} |
| Remix x4, sequential: first image | ${R.remix4.sequential.first.n} | ${fmt(R.remix4.sequential.first)} |
| Remix x4, parallel: first image | ${R.remix4.parallel.first.n} | ${fmt(R.remix4.parallel.first)} |
| Trace (${R.trace.requests} remix x2 requests, ${R.trace.uniquePrompts} prompts), cache off | ${R.trace.cacheOff.request.n} | ${fmt(R.trace.cacheOff.request)} |
| Same trace, cache on | ${R.trace.cacheOn.request.n} | ${fmt(R.trace.cacheOn.request)} |

Upstream calls for the trace: cache off ${R.trace.cacheOff.upstreamCalls}, cache on ${R.trace.cacheOn.upstreamCalls} (${R.trace.cacheOn.hits} cache hits).
Raw timings: \`results/bench-${stamp}.json\`.
${R.errors.length ? "\nErrors:\n" + R.errors.map((e) => `- ${e}`).join("\n") : ""}
`;
writeFileSync(`results/RESULTS.md`, md);
console.log("\n" + md);
