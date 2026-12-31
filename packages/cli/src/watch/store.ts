import { constants } from "node:fs";
import { mkdir, open, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { UsageError } from "../args.ts";

/** `HOOK_HARNESS_STATE_DIR`, else `$XDG_STATE_HOME/hook-harness`, else `~/.local/state/hook-harness`. */
export function stateDir(env: NodeJS.ProcessEnv): string {
  if (env.HOOK_HARNESS_STATE_DIR) return env.HOOK_HARNESS_STATE_DIR;
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "hook-harness");
}

function cursorPath(env: NodeJS.ProcessEnv, name: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new UsageError(`invalid --cursor name "${name}"`);
  return join(stateDir(env), "cursors", `${name}.json`);
}

/** The stored encoded cursor, if any. */
export async function readCursor(
  env: NodeJS.ProcessEnv,
  name: string,
): Promise<string | undefined> {
  const path = cursorPath(env, name);
  try {
    return (JSON.parse(await readFile(path, "utf8")) as { cursor: string }).cursor;
  } catch {
    return undefined;
  }
}

/**
 * Overwrites in place. Truncating or replacing a file that was just saved can block for seconds
 * while the disk flushes the previous save (#110). A shorter cursor is padded with spaces, which
 * JSON ignores, to cover the old text.
 */
export async function writeCursor(
  env: NodeJS.ProcessEnv,
  name: string,
  cursor: string,
): Promise<void> {
  const path = cursorPath(env, name);
  await mkdir(join(stateDir(env), "cursors"), { recursive: true });
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT);
  try {
    const { size } = await file.stat();
    await file.writeFile(`${JSON.stringify({ cursor }).padEnd(size - 1)}\n`);
  } finally {
    await file.close();
  }
}
