// Small SQL/D1 helpers shared by routes and shared modules.

/** Splits items into chunks (D1 allows at most 100 bound params per statement). */
export function inputChunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  if (size <= 0) return out;
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Builds `?, ?, ?` placeholders for an IN clause. */
export function placeholders(count: number): string {
  return new Array(Math.max(0, count)).fill("?").join(", ");
}
