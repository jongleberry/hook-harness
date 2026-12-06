import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { defaultSleep } from "../sleep.ts";
import { resolveGitHubToken } from "./token.ts";

describe("resolveGitHubToken", () => {
  it("prefers GH_TOKEN, then GITHUB_TOKEN, without running gh", async () => {
    const run = vi.fn(async () => "from-gh\n");
    expect(await resolveGitHubToken({ GH_TOKEN: "a", GITHUB_TOKEN: "b" }, run)).toBe("a");
    expect(await resolveGitHubToken({ GH_TOKEN: "", GITHUB_TOKEN: "b" }, run)).toBe("b");
    expect(run).not.toHaveBeenCalled();
  });

  it("falls back to `gh auth token`, and never throws", async () => {
    expect(await resolveGitHubToken({}, async () => "from-gh\n")).toBe("from-gh");
    expect(await resolveGitHubToken({}, async () => "\n")).toBeUndefined();
    const fail = async () => {
      throw new Error("not logged in");
    };
    expect(await resolveGitHubToken({}, fail)).toBeUndefined();
  });

  it("runs the real gh found on PATH, and copes without one", async () => {
    const bin = await mkdtemp(join(tmpdir(), "hh-gh-"));
    await writeFile(join(bin, "gh"), '#!/bin/sh\n[ "$1 $2" = "auth token" ] && echo gho_fake\n');
    await chmod(join(bin, "gh"), 0o755);
    expect(await resolveGitHubToken({ PATH: bin })).toBe("gho_fake");
    expect(
      await resolveGitHubToken({ PATH: await mkdtemp(join(tmpdir(), "hh-none-")) }),
    ).toBeUndefined();
  });
});

describe("defaultSleep", () => {
  it("resolves after the delay, and early when aborted", async () => {
    await defaultSleep(1, new AbortController().signal);
    const controller = new AbortController();
    const slept = defaultSleep(60_000, controller.signal);
    controller.abort();
    await slept;
  });
});
