import { createHash } from "node:crypto";

/** Small LRU cache with a time-to-live. Map keeps insertion order, so the first key is the oldest. */
export class LruCache<V> {
  private readonly map = new Map<string, { value: V; expires: number }>();
  hits = 0;
  misses = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    const entry = this.map.get(key);
    if (!entry || entry.expires <= this.now()) {
      if (entry) this.map.delete(key);
      this.misses++;
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry); // mark as most recently used
    this.hits++;
    return entry.value;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, { value, expires: this.now() + this.ttlMs });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }
}

export function cacheKey(model: string, steps: number, prompt: string): string {
  return createHash("sha256").update(`${model}\u0000${steps}\u0000${prompt}`).digest("hex");
}

/**
 * Single-flight: if the same key is already being generated, later callers wait for the same
 * promise instead of paying for a second upstream call.
 */
export class SingleFlight<V> {
  private readonly pending = new Map<string, Promise<V>>();
  shared = 0;

  run(key: string, fn: () => Promise<V>): Promise<V> {
    const existing = this.pending.get(key);
    if (existing) {
      this.shared++;
      return existing;
    }
    const p = fn().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }
}
