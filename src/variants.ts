// "Remix": one user prompt becomes N variant prompts. Deterministic on purpose, so the same
// remix request maps to the same cache keys (an LLM rewriter would make caching useless and
// add its own latency; see BUILD_LOG).

export const STYLES = [
  "cinematic lighting, 35mm photo",
  "watercolor illustration",
  "isometric 3D render",
  "anime key visual",
  "pixel art, 16-bit",
  "oil painting, impressionist",
  "neon cyberpunk night scene",
  "paper cut-out collage",
] as const;

export function remixPrompts(prompt: string, n: number): string[] {
  const base = normalizePrompt(prompt);
  if (!base) throw new Error("prompt is empty");
  if (!Number.isInteger(n) || n < 1 || n > STYLES.length) {
    throw new Error(`n must be an integer from 1 to ${STYLES.length}`);
  }
  return STYLES.slice(0, n).map((style) => `${base}, ${style}`);
}

/** Collapse whitespace and trim, so "a  cat " and "a cat" share a cache entry. */
export function normalizePrompt(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim();
}
