import { execFile } from "node:child_process";

/** Runs `gh auth token` and resolves its stdout; rejects when `gh` is missing or logged out. */
export type RunGh = (env: NodeJS.ProcessEnv) => Promise<string>;

const runGh: RunGh = (env) =>
  new Promise((resolve, reject) => {
    execFile("gh", ["auth", "token"], { env, timeout: 5000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });

/**
 * A GitHub token for Event Streams: `GH_TOKEN`, else `GITHUB_TOKEN`, else `gh auth token`. Undefined
 * when none is available. Never throws.
 */
export async function resolveGitHubToken(
  env: NodeJS.ProcessEnv = process.env,
  run: RunGh = runGh,
): Promise<string | undefined> {
  const fromEnv = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (fromEnv) return fromEnv;
  try {
    return (await run(env)).trim() || undefined;
  } catch {
    return undefined;
  }
}
