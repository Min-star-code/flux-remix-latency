import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudflareFluxProvider, clampSteps, FakeProvider, ProviderError } from "../src/provider.js";
import { RemixService } from "../src/remix.js";
import { createApp, parseRemixBody } from "../src/server.js";

describe("RemixService", () => {
  it("sequential (concurrency 1) runs one upstream call at a time", async () => {
    const p = new FakeProvider(() => 20);
    const s = new RemixService(p, { concurrency: 1, cache: false });
    const r = await s.remix("cat", 4);
    expect(p.maxInFlight).toBe(1);
    expect(r.variants.every((v) => v.ok)).toBe(true);
    expect(r.totalMs).toBeGreaterThanOrEqual(75);
  });

  it("parallel (concurrency 4) overlaps calls and is faster", async () => {
    const p = new FakeProvider(() => 40);
    const s = new RemixService(p, { concurrency: 4, cache: false });
    const r = await s.remix("cat", 4);
    expect(p.maxInFlight).toBe(4);
    expect(r.totalMs).toBeLessThan(140); // sequential would be >= 160
    expect(r.firstMs).toBeLessThanOrEqual(r.totalMs);
  });

  it("serves a repeated remix from cache with no new upstream calls", async () => {
    const p = new FakeProvider(() => 10);
    const s = new RemixService(p, { concurrency: 4, cache: true });
    await s.remix("cat", 3);
    const again = await s.remix("cat", 3);
    expect(p.calls).toHaveLength(3);
    expect(again.variants.map((v) => (v.ok ? v.source : "err"))).toEqual(["cache", "cache", "cache"]);
    expect(s.stats()).toMatchObject({ upstreamCalls: 3, cacheHits: 3 });
  });

  it("two identical requests at the same time share upstream calls (single-flight)", async () => {
    const p = new FakeProvider(() => 30);
    const s = new RemixService(p, { concurrency: 4, cache: true });
    const [a, b] = await Promise.all([s.remix("dog", 2), s.remix("dog", 2)]);
    expect(p.calls).toHaveLength(2);
    const sources = [...a.variants, ...b.variants].map((v) => (v.ok ? v.source : "err")).sort();
    expect(sources).toEqual(["shared", "shared", "upstream", "upstream"]);
  });

  it("with cache off, every request goes upstream", async () => {
    const p = new FakeProvider(() => 5);
    const s = new RemixService(p, { concurrency: 4, cache: false });
    await s.remix("cat", 2);
    await s.remix("cat", 2);
    expect(p.calls).toHaveLength(4);
  });

  it("a failed variant is reported without failing the others, and is not cached", async () => {
    let fail = true;
    const p = new FakeProvider(() => 5, (prompt) => fail && prompt.includes("watercolor"));
    const s = new RemixService(p, { concurrency: 4, cache: true });
    const r = await s.remix("cat", 3);
    expect(r.variants.filter((v) => v.ok)).toHaveLength(2);
    expect(r.variants[1]).toMatchObject({ ok: false, error: "fake failure" });
    fail = false;
    const r2 = await s.remix("cat", 3);
    expect(r2.variants[1]).toMatchObject({ ok: true, source: "upstream" });
  });

  it("calls onVariant as each image finishes (fast ones first)", async () => {
    const p = new FakeProvider((prompt) => (prompt.includes("cinematic") ? 60 : 5));
    const s = new RemixService(p, { concurrency: 4, cache: false });
    const order: number[] = [];
    await s.remix("cat", 3, (v) => order.push(v.index));
    expect(order[order.length - 1]).toBe(0);
  });
});

describe("CloudflareFluxProvider", () => {
  const ok = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("posts prompt and steps to the Workers AI endpoint and returns the base64 image", async () => {
    const f = ok({ success: true, result: { image: "QUJD" } });
    const p = new CloudflareFluxProvider({ accountId: "acc", apiToken: "tok", fetchImpl: f });
    const img = await p.generate("a cat", { steps: 20 });
    expect(img.base64).toBe("QUJD");
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/ai/run/@cf/black-forest-labs/flux-1-schnell");
    expect(JSON.parse(init.body)).toEqual({ prompt: "a cat", steps: 8 });
    expect(init.headers.Authorization).toBe("Bearer tok");
  });

  it("marks 429 as retryable and 400 as not", async () => {
    const p429 = new CloudflareFluxProvider({ accountId: "a", apiToken: "t", fetchImpl: ok({ errors: [] }, 429) });
    await expect(p429.generate("x")).rejects.toMatchObject({ status: 429, retryable: true });
    const p400 = new CloudflareFluxProvider({ accountId: "a", apiToken: "t", fetchImpl: ok({ errors: [] }, 400) });
    await expect(p400.generate("x")).rejects.toMatchObject({ status: 400, retryable: false });
  });

  it("rejects a 200 response without an image", async () => {
    const p = new CloudflareFluxProvider({ accountId: "a", apiToken: "t", fetchImpl: ok({ success: false, errors: ["quota"] }) });
    await expect(p.generate("x")).rejects.toBeInstanceOf(ProviderError);
  });

  it("refuses to start without credentials", () => {
    expect(() => new CloudflareFluxProvider({ accountId: "", apiToken: "" })).toThrow(/CLOUDFLARE/);
  });

  it("clamps steps to 1-8", () => {
    expect([clampSteps(0), clampSteps(4.4), clampSteps(99), clampSteps(NaN)]).toEqual([1, 4, 8, 4]);
  });
});

describe("HTTP API", () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  async function start() {
    const s = new RemixService(new FakeProvider(() => 5), { concurrency: 4, cache: true });
    const server = createApp(s, "does-not-exist").listen(0);
    await new Promise((r) => server.once("listening", r));
    close = () => server.close();
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("streams one NDJSON line per variant and a done line", async () => {
    const base = await start();
    const res = await fetch(`${base}/api/remix`, { method: "POST", body: JSON.stringify({ prompt: "cat", n: 3 }) });
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.filter((l) => l.type === "variant")).toHaveLength(3);
    expect(lines[lines.length - 1].type).toBe("done");
    const stats = await (await fetch(`${base}/api/stats`)).json();
    expect(stats.upstreamCalls).toBe(3);
  });

  it("returns 400 for bad input and 404 for unknown paths", async () => {
    const base = await start();
    const bad = await fetch(`${base}/api/remix`, { method: "POST", body: JSON.stringify({ prompt: "", n: 3 }) });
    expect(bad.status).toBe(400);
    const notJson = await fetch(`${base}/api/remix`, { method: "POST", body: "{" });
    expect(notJson.status).toBe(400);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it("validates the body", () => {
    expect(parseRemixBody({ prompt: "x" })).toEqual({ prompt: "x", n: 4 });
    expect(() => parseRemixBody({ prompt: "x", n: 9 })).toThrow();
    expect(() => parseRemixBody({ prompt: "x".repeat(501) })).toThrow();
  });
});

describe("timing fields", () => {
  it("variant ms includes queueing but upstreamMs does not", async () => {
    const p = new FakeProvider(() => 30);
    const s = new RemixService(p, { concurrency: 1, cache: false });
    const r = await s.remix("cat", 3);
    const last = r.variants[2];
    if (!last.ok) throw new Error("expected ok");
    expect(last.ms).toBeGreaterThanOrEqual(85); // waited for two earlier calls
    expect(last.upstreamMs!).toBeLessThan(60);
  });
});
