import { describe, expect, it } from "vitest";
import { cacheKey, LruCache, SingleFlight } from "../src/cache.js";
import { createLimiter } from "../src/limit.js";
import { percentile, summarize } from "../src/stats.js";
import { normalizePrompt, remixPrompts, STYLES } from "../src/variants.js";

describe("percentile", () => {
  it("uses nearest rank", () => {
    const xs = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(xs, 50)).toBe(50);
    expect(percentile(xs, 95)).toBe(100);
    expect(percentile(xs, 0)).toBe(10);
  });
  it("does not depend on input order and handles empty input", () => {
    expect(percentile([3, 1, 2], 50)).toBe(2);
    expect(percentile([], 50)).toBeNaN();
  });
  it("summarizes", () => {
    expect(summarize([1, 2, 3, 4])).toMatchObject({ n: 4, min: 1, max: 4, mean: 2.5, p50: 2 });
  });
});

describe("remixPrompts", () => {
  it("is deterministic and appends one style per variant", () => {
    const a = remixPrompts("a red fox", 3);
    expect(a).toEqual(remixPrompts("a red fox", 3));
    expect(a).toHaveLength(3);
    expect(a[0]).toBe(`a red fox, ${STYLES[0]}`);
  });
  it("normalizes whitespace so near-duplicate prompts share cache keys", () => {
    expect(normalizePrompt("  a   red\nfox ")).toBe("a red fox");
    expect(remixPrompts(" a  red fox", 1)).toEqual(remixPrompts("a red fox", 1));
  });
  it("rejects bad input", () => {
    expect(() => remixPrompts("   ", 2)).toThrow();
    expect(() => remixPrompts("x", 0)).toThrow();
    expect(() => remixPrompts("x", STYLES.length + 1)).toThrow();
  });
});

describe("LruCache", () => {
  it("evicts the least recently used entry", () => {
    const c = new LruCache<number>(2, 1000);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a"); // a is now newest
    c.set("c", 3);
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe(1);
    expect(c.get("c")).toBe(3);
  });
  it("expires entries after the TTL and counts hits/misses", () => {
    let now = 0;
    const c = new LruCache<string>(10, 100, () => now);
    c.set("k", "v");
    now = 99;
    expect(c.get("k")).toBe("v");
    now = 100;
    expect(c.get("k")).toBeUndefined();
    expect(c.hits).toBe(1);
    expect(c.misses).toBe(1);
    expect(c.size).toBe(0);
  });
  it("keys differ by model, steps and prompt", () => {
    const k = cacheKey("m", 4, "p");
    expect(cacheKey("m", 8, "p")).not.toBe(k);
    expect(cacheKey("m2", 4, "p")).not.toBe(k);
    expect(cacheKey("m", 4, "p2")).not.toBe(k);
  });
});

describe("SingleFlight", () => {
  it("shares one call between concurrent callers and clears afterwards", async () => {
    const sf = new SingleFlight<number>();
    let calls = 0;
    const fn = () => new Promise<number>((r) => setTimeout(() => r(++calls), 10));
    const [a, b] = await Promise.all([sf.run("k", fn), sf.run("k", fn)]);
    expect([a, b, calls, sf.shared]).toEqual([1, 1, 1, 1]);
    expect(await sf.run("k", fn)).toBe(2);
  });
  it("does not cache failures", async () => {
    const sf = new SingleFlight<number>();
    await expect(sf.run("k", () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await sf.run("k", async () => 7)).toBe(7);
  });
});

describe("createLimiter", () => {
  it("never runs more than max tasks at once and keeps FIFO order", async () => {
    const limit = createLimiter(2);
    let active = 0;
    let peak = 0;
    const started: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        limit(async () => {
          started.push(i);
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          active--;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(started).toEqual([0, 1, 2, 3, 4]);
  });
  it("keeps going after a task fails", async () => {
    const limit = createLimiter(1);
    const a = limit(() => Promise.reject(new Error("boom")));
    const b = limit(async () => "ok");
    await expect(a).rejects.toThrow("boom");
    expect(await b).toBe("ok");
  });
});
