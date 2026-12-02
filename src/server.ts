import { createReadStream, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnv } from "./config.js";
import { CloudflareFluxProvider, FakeProvider, type ImageProvider } from "./provider.js";
import { RemixService } from "./remix.js";

const MAX_BODY = 10_000;

async function readJson(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) throw new HttpError(413, "body too large");
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

export function parseRemixBody(body: unknown): { prompt: string; n: number } {
  const b = body as { prompt?: unknown; n?: unknown };
  if (typeof b?.prompt !== "string" || b.prompt.trim() === "") throw new HttpError(400, "prompt is required");
  if (b.prompt.length > 500) throw new HttpError(400, "prompt is too long (max 500 characters)");
  const n = b.n === undefined ? 4 : b.n;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 8) throw new HttpError(400, "n must be 1-8");
  return { prompt: b.prompt, n };
}

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

export function createApp(service: RemixService, staticDir = "dist") {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "POST" && url.pathname === "/api/remix") {
        const { prompt, n } = parseRemixBody(await readJson(req));
        // Stream one JSON line per finished image (NDJSON), then a summary line.
        res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
        const result = await service.remix(prompt, n, (v) => res.write(JSON.stringify({ type: "variant", ...v }) + "\n"));
        res.end(JSON.stringify({ type: "done", firstMs: result.firstMs, totalMs: result.totalMs }) + "\n");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/stats") return sendJson(res, 200, service.stats());
      if (req.method === "GET") {
        const file = normalize(join(staticDir, url.pathname === "/" ? "index.html" : url.pathname));
        if (file.startsWith(normalize(staticDir)) && existsSync(file)) {
          res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream" });
          createReadStream(file).pipe(res);
          return;
        }
      }
      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (res.headersSent) res.end(JSON.stringify({ type: "error", error: (err as Error).message }) + "\n");
      else sendJson(res, status, { error: (err as Error).message });
    }
  });
}

// pathToFileURL handles spaces in the path (a plain `file://${argv[1]}` did not; see BUILD_LOG P4).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnv();
  const fake = process.env.FAKE_PROVIDER === "1";
  const provider: ImageProvider = fake
    ? new FakeProvider(() => 300 + Math.random() * 400)
    : new CloudflareFluxProvider({
        accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
        apiToken: process.env.CLOUDFLARE_API_TOKEN ?? "",
      });
  const service = new RemixService(provider, { concurrency: 4, cache: true });
  const port = Number(process.env.PORT ?? 8787);
  createApp(service).listen(port, () => console.log(`remix service on http://localhost:${port} (${provider.model})`));
}
