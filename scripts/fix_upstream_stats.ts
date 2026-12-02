// One-off correction for the 2026-12-02 run (see BUILD_LOG P3).
// That run recorded each variant's end-to-end time as "upstream latency". In the sequential
// (concurrency 1) runs that includes waiting for earlier variants, so those 20 values are not
// model-call times. This drops them and recomputes from the 72 calls that never waited in a
// queue (parallel remixes with 4 slots for 4 variants, and the trace with 4 slots for 2).
import { readFileSync, writeFileSync } from "node:fs";
import { summarize } from "../src/stats.js";

const file = process.argv[2];
const run = JSON.parse(readFileSync(file, "utf8"));
const u: number[] = run.raw.upstreamMs;
// Part B logged 8 values per prompt: 4 for the mode that ran first, then 4 for the other.
// Even prompts ran sequential first, odd prompts parallel first.
const clean: number[] = [];
for (let i = 0; i < 5; i++) {
  const block = u.slice(8 * i, 8 * i + 8);
  clean.push(...(i % 2 === 0 ? block.slice(4) : block.slice(0, 4)));
}
clean.push(...u.slice(40));
// Sanity check: the max of each dropped block must equal that prompt's sequential total.
for (let i = 0; i < 5; i++) {
  const seqBlock = i % 2 === 0 ? u.slice(8 * i, 8 * i + 4) : u.slice(8 * i + 4, 8 * i + 8);
  if (Math.abs(Math.max(...seqBlock) - run.raw.seq.total[i]) > 50) throw new Error(`block ${i} does not match`);
}
run.upstreamNoQueue = { note: "72 model calls with no queueing; see BUILD_LOG P3", ...summarize(clean), values: clean };
writeFileSync(file, JSON.stringify(run, null, 2));
console.log(JSON.stringify({ ...summarize(clean), n: clean.length }));
