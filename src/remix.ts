import { cacheKey, LruCache, SingleFlight } from "./cache.js";
import { createLimiter } from "./limit.js";
import { clampSteps, type ImageProvider } from "./provider.js";
import { LatencyWindow } from "./stats.js";
import { remixPrompts } from "./variants.js";

export interface RemixOptions {
  /** Upstream calls allowed at once. 1 = sequential (the baseline). */
  concurrency: number;
  /** Turn the LRU cache + single-flight on or off (off = baseline). */
  cache: boolean;
  steps?: number;
  cacheEntries?: number;
  cacheTtlMs?: number;
}

export type VariantResult =
  | {
      index: number;
      prompt: string;
      ok: true;
      base64: string;
      /** End-to-end ms for this variant, including time spent waiting for a concurrency slot. */
      ms: number;
      /** Only the model call itself (no queueing); set when this request made the upstream call. */
      upstreamMs?: number;
      source: "upstream" | "cache" | "shared";
    }
  | { index: number; prompt: string; ok: false; error: string; ms: number };

export interface RemixResult {
  prompt: string;
  variants: VariantResult[];
  /** ms from request start until the first image was ready. */
  firstMs: number;
  /** ms from request start until every variant settled. */
  totalMs: number;
}

/** The remix service: prompt -> N variant prompts -> images, with optional parallelism and caching. */
export class RemixService {
  readonly upstreamLatency = new LatencyWindow();
  readonly requestLatency = new LatencyWindow();
  upstreamCalls = 0;
  private readonly limit: ReturnType<typeof createLimiter>;
  private readonly cache: LruCache<string>;
  private readonly flight = new SingleFlight<{ base64: string; ms: number }>();

  constructor(private readonly provider: ImageProvider, private readonly opts: RemixOptions) {
    this.limit = createLimiter(opts.concurrency);
    this.cache = new LruCache(opts.cacheEntries ?? 500, opts.cacheTtlMs ?? 60 * 60 * 1000);
  }

  get steps() {
    return clampSteps(this.opts.steps ?? 4);
  }

  /** Generate one image, going through the cache and single-flight when enabled. */
  async image(
    prompt: string,
  ): Promise<{ base64: string; ms: number; upstreamMs?: number; source: "upstream" | "cache" | "shared" }> {
    const t0 = performance.now();
    const call = async () => {
      this.upstreamCalls++;
      const img = await this.limit(() => this.provider.generate(prompt, { steps: this.steps }));
      this.upstreamLatency.add(img.ms);
      return img;
    };
    if (!this.opts.cache) {
      const img = await call();
      return { base64: img.base64, ms: performance.now() - t0, upstreamMs: img.ms, source: "upstream" };
    }
    const key = cacheKey(this.provider.model, this.steps, prompt);
    const hit = this.cache.get(key);
    if (hit) return { base64: hit, ms: performance.now() - t0, source: "cache" };
    let mine = false; // set synchronously if this caller starts the upstream call
    const img = await this.flight.run(key, async () => {
      mine = true;
      const r = await call();
      this.cache.set(key, r.base64);
      return r;
    });
    return mine
      ? { base64: img.base64, ms: performance.now() - t0, upstreamMs: img.ms, source: "upstream" }
      : { base64: img.base64, ms: performance.now() - t0, source: "shared" };
  }

  /**
   * Run a remix. `onVariant` fires as each image finishes, so a client can show the first
   * image before the last one is done.
   */
  async remix(prompt: string, n: number, onVariant?: (v: VariantResult) => void): Promise<RemixResult> {
    const prompts = remixPrompts(prompt, n);
    const t0 = performance.now();
    let firstMs = NaN;
    const variants = await Promise.all(
      prompts.map(async (p, index): Promise<VariantResult> => {
        let v: VariantResult;
        try {
          const img = await this.image(p);
          v = { index, prompt: p, ok: true, ...img };
          if (Number.isNaN(firstMs)) firstMs = performance.now() - t0;
        } catch (err) {
          // One failed variant should not throw away the others.
          v = { index, prompt: p, ok: false, error: (err as Error).message, ms: performance.now() - t0 };
        }
        onVariant?.(v);
        return v;
      }),
    );
    const totalMs = performance.now() - t0;
    this.requestLatency.add(totalMs);
    return { prompt, variants, firstMs, totalMs };
  }

  stats() {
    return {
      model: this.provider.model,
      steps: this.steps,
      concurrency: this.opts.concurrency,
      cache: this.opts.cache,
      upstreamCalls: this.upstreamCalls,
      cacheHits: this.cache.hits,
      cacheMisses: this.cache.misses,
      sharedInFlight: this.flight.shared,
      upstream: this.upstreamLatency.summary(),
      request: this.requestLatency.summary(),
    };
  }
}
