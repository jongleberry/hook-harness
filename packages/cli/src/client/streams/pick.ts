/** The value at `path` in parsed JSON, or undefined when any step is not an object. */
export function at(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** The string at `path`, else null. */
export function text(value: unknown, ...path: string[]): string | null {
  const found = at(value, ...path);
  return typeof found === "string" ? found : null;
}

/** The number at `path`, else null. */
export function num(value: unknown, ...path: string[]): number | null {
  const found = at(value, ...path);
  return typeof found === "number" ? found : null;
}
