import { loadEnv } from "../src/config.js";
import { CloudflareFluxProvider } from "../src/provider.js";

export function realProvider() {
  loadEnv();
  return new CloudflareFluxProvider({
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
    apiToken: process.env.CLOUDFLARE_API_TOKEN ?? "",
    timeoutMs: 60_000,
  });
}
