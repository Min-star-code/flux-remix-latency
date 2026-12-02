import { useState } from "react";
import { createRoot } from "react-dom/client";

type Variant =
  | { index: number; prompt: string; ok: true; base64: string; ms: number; source: string }
  | { index: number; prompt: string; ok: false; error: string; ms: number };

function App() {
  const [prompt, setPrompt] = useState("a corgi astronaut floating above the moon");
  const [n, setN] = useState(4);
  const [variants, setVariants] = useState<Variant[]>([]);
  const [summary, setSummary] = useState<{ firstMs: number; totalMs: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    setBusy(true);
    setVariants([]);
    setSummary(null);
    setError("");
    try {
      const res = await fetch("/api/remix", { method: "POST", body: JSON.stringify({ prompt, n }) });
      if (!res.ok || !res.body) throw new Error((await res.json()).error ?? res.statusText);
      // Read the NDJSON stream so each image shows as soon as it is ready.
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines.filter(Boolean)) {
          const msg = JSON.parse(line);
          if (msg.type === "variant") setVariants((vs) => [...vs, msg]);
          else if (msg.type === "done") setSummary(msg);
          else if (msg.type === "error") setError(msg.error);
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const sorted = [...variants].sort((a, b) => a.index - b.index);
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 960, margin: "2rem auto", padding: "0 1rem" }}>
      <h1 style={{ fontSize: 22 }}>Remix: one prompt, {n} styles</h1>
      <div style={{ display: "flex", gap: 8 }}>
        <input value={prompt} onChange={(e) => setPrompt(e.target.value)} style={{ flex: 1, padding: 8 }} aria-label="Prompt" />
        <select value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="Variants">
          {[1, 2, 4, 6, 8].map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
        <button onClick={run} disabled={busy || !prompt.trim()} style={{ padding: "8px 16px" }}>
          {busy ? "Generating…" : "Remix"}
        </button>
      </div>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {summary && (
        <p>
          First image {(summary.firstMs / 1000).toFixed(2)} s · all {variants.length} {(summary.totalMs / 1000).toFixed(2)} s
        </p>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12, marginTop: 16 }}>
        {sorted.map((v) => (
          <figure key={v.index} style={{ margin: 0 }}>
            {v.ok ? (
              <img src={`data:image/jpeg;base64,${v.base64}`} alt={v.prompt} style={{ width: "100%", borderRadius: 8 }} />
            ) : (
              <div style={{ aspectRatio: "1", background: "#eee", display: "grid", placeItems: "center" }}>failed</div>
            )}
            <figcaption style={{ fontSize: 12, color: "#555" }}>
              {(v.ms / 1000).toFixed(2)} s {v.ok ? `· ${v.source}` : `· ${v.error}`}
              <br />
              {v.prompt.split(", ").slice(-1)[0]}
            </figcaption>
          </figure>
        ))}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
