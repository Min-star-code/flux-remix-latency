// An image provider turns one prompt into one image. The service only depends on this
// interface, so tests use a fake provider and the benchmark uses the real one.

export interface GenerateOptions {
  steps?: number;
  signal?: AbortSignal;
}

export interface GeneratedImage {
  /** Base64-encoded image bytes, as returned by the model API. */
  base64: string;
  /** Wall-clock milliseconds for the upstream call. */
  ms: number;
}

export interface ImageProvider {
  readonly model: string;
  generate(prompt: string, opts?: GenerateOptions): Promise<GeneratedImage>;
}

export class ProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = false) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface CloudflareConfig {
  accountId: string;
  apiToken: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Cloudflare Workers AI, model @cf/black-forest-labs/flux-1-schnell (default 4 steps, max 8). */
export class CloudflareFluxProvider implements ImageProvider {
  readonly model: string;
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly cfg: CloudflareConfig) {
    if (!cfg.accountId || !cfg.apiToken) {
      throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set (see .env.example)");
    }
    this.model = cfg.model ?? "@cf/black-forest-labs/flux-1-schnell";
    this.url = `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/run/${this.model}`;
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  async generate(prompt: string, opts: GenerateOptions = {}): Promise<GeneratedImage> {
    const steps = clampSteps(opts.steps ?? 4);
    const timeout = AbortSignal.timeout(this.cfg.timeoutMs ?? 30_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const t0 = performance.now();
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.cfg.apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, steps }),
        signal,
      });
    } catch (err) {
      throw new ProviderError(`request failed: ${(err as Error).message}`, undefined, true);
    }
    const text = await res.text();
    const ms = performance.now() - t0;
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new ProviderError(`HTTP ${res.status}: ${text.slice(0, 300)}`, res.status, retryable);
    }
    let body: { success?: boolean; result?: { image?: unknown }; errors?: unknown };
    try {
      body = JSON.parse(text);
    } catch {
      throw new ProviderError("response was not JSON", res.status);
    }
    const image = body.result?.image;
    if (body.success === false || typeof image !== "string" || image.length === 0) {
      throw new ProviderError(`no image in response: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`, res.status);
    }
    return { base64: image, ms };
  }
}

export function clampSteps(steps: number): number {
  if (!Number.isFinite(steps)) return 4;
  return Math.min(8, Math.max(1, Math.round(steps)));
}

/** Deterministic stand-in used by tests and the offline demo. */
export class FakeProvider implements ImageProvider {
  readonly model = "fake";
  calls: string[] = [];
  inFlight = 0;
  maxInFlight = 0;

  constructor(
    private readonly latencyMs: (prompt: string) => number = () => 50,
    private readonly failWhen: (prompt: string) => boolean = () => false,
  ) {}

  async generate(prompt: string): Promise<GeneratedImage> {
    this.calls.push(prompt);
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    const t0 = performance.now();
    try {
      await new Promise((r) => setTimeout(r, this.latencyMs(prompt)));
      if (this.failWhen(prompt)) throw new ProviderError("fake failure", 500, true);
      return { base64: Buffer.from(`img:${prompt}`).toString("base64"), ms: performance.now() - t0 };
    } finally {
      this.inFlight--;
    }
  }
}
