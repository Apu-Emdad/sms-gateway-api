// 1 s, 2 s, 4 s ... up to capMs, give or take 20%, so retries do not all land together
export function backoffMs(attempt: number, capMs: number): number {
  const base = Math.min(1000 * 2 ** (attempt - 1), capMs);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}
