/** Nearest-rank percentile (p in 0..100). Returns NaN for an empty list. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

export interface Summary {
  n: number;
  p50: number;
  p95: number;
  mean: number;
  min: number;
  max: number;
}

export function summarize(values: number[]): Summary {
  const n = values.length;
  const mean = n ? values.reduce((a, b) => a + b, 0) / n : NaN;
  return {
    n,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    mean,
    min: n ? Math.min(...values) : NaN,
    max: n ? Math.max(...values) : NaN,
  };
}

/** Rolling window of recent latencies for the /api/stats endpoint. */
export class LatencyWindow {
  private readonly values: number[] = [];
  constructor(private readonly size = 500) {}
  add(ms: number) {
    this.values.push(ms);
    if (this.values.length > this.size) this.values.shift();
  }
  summary(): Summary {
    return summarize(this.values);
  }
}
