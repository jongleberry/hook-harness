import { spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classify, commandOf } from "./block-gh-polling.ts";

const script = fileURLToPath(new URL("./block-gh-polling.ts", import.meta.url));

function run(stdin: string, path = script) {
  return spawnSync("node", [path], { input: stdin, encoding: "utf8" });
}

describe("classify: denied", () => {
  it.each([
    "gh run watch 123",
    "gh run watch --exit-status 123 && echo done",
    "gh -R owner/repo run watch 1",
    "gh run --repo owner/repo watch 1",
    "cd repo && gh run watch",
    "timeout 600 gh run watch 5",
    "sleep 240; gh run view 1",
    "sleep 60 && gh api repos/o/r/actions/runs",
    "until gh run view 1 --json conclusion | grep success; do sleep 5; done",
    "while ! gh pr view 1 --json mergedAt -q .mergedAt | grep -q T; do :; done",
    "while true; do\n  gh run list\ndone",
    'while true; do echo "is the run done"; s=$(gh run view 42 --json status); done',
    "{ gh run watch 123; }",
    "cat <<EOF > notes.txt; gh run watch 1\nbody\nEOF",
    "while read -r n; do echo $n; done < f; while ! gh run view 1 | grep -q done; do :; done",
    `bash -c "sleep 30; gh run view 1"`,
  ])("denies %j", (command) => {
    expect(classify(command)).toContain("pr-shepherd");
  });

  it("routes non-PR waits to hook-harness", () => {
    expect(classify("gh run watch 1")).toContain(
      "hook-harness wait --owner <owner> --on workflow:",
    );
  });
});

describe("classify: allowed", () => {
  it.each([
    // GitHub Event Streams is pushed, not polled.
    "gh event listen",
    "gh event --repo owner/repo listen",
    "gh event listen --resource https://github.com/o/r/pull/1 --event com.github.pull_request.state.changed.v1",
    "gh pr checks --watch",
    "gh pr checks 12 --watch --fail-fast",
    "gh run view 123",
    "gh run view 123 --log-failed",
    "gh run list --limit 5",
    "gh api repos/o/r/pulls/1",
    "hook-harness wait --on workflow:ci@main --since 2026-01-01T00:00:00Z",
    "pr-shepherd 12",
    "sleep 5",
    "until curl -s localhost:3000; do sleep 1; done",
    "while read -r n; do gh pr view $n; done < prs.txt",
    "until curl -fsS localhost:3000/health; do :; done; gh run view 42",
    "echo gh run watch",
    "ls",
  ])("allows %j", (command) => {
    expect(classify(command)).toBeNull();
  });

  it("ignores text inside a quoted heredoc", () => {
    const command =
      "gh pr create --body-file - <<'EOF'\nDo not run gh run watch or sleep 5; gh run view\nEOF";

    expect(classify(command)).toBeNull();
  });

  it("ignores a commit message heredoc inside $(...)", () => {
    const command = `git commit -m "$(cat <<'EOF'\nstop using gh event listen\nEOF\n)"`;

    expect(classify(command)).toBeNull();
  });

  it("ignores quoted --body and --title values", () => {
    expect(classify(`gh pr create --body "avoid gh run watch" --title 'x'`)).toBeNull();
  });

  it("ignores a quoted -m value", () => {
    expect(classify(`git commit -m "replace sleep 60 && gh api polling"`)).toBeNull();
  });
});

describe("commandOf", () => {
  it("reads tool_input.command", () => {
    expect(commandOf(JSON.stringify({ tool_input: { command: "ls" } }))).toBe("ls");
  });

  it.each(["", "not json", "null", "{}", '{"tool_input":{"command":5}}'])(
    "returns null for %j",
    (stdin) => {
      expect(commandOf(stdin)).toBeNull();
    },
  );
});

describe("hook process", () => {
  it("exits 2 with the reason on stderr for a denied command", () => {
    const result = run(JSON.stringify({ tool_input: { command: "gh run watch 123" } }));

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("pr-shepherd");
    expect(result.stdout).toBe("");
  });

  it("exits 0 silently for an allowed command", () => {
    const result = run(JSON.stringify({ tool_input: { command: "gh run view 1" } }));

    expect(result).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });

  it("still denies when the script is reached through a symlink", () => {
    const link = join(mkdtempSync(join(tmpdir(), "block-gh-polling-")), "hook.ts");
    symlinkSync(script, link);

    const result = run(JSON.stringify({ tool_input: { command: "gh run watch 1" } }), link);

    expect(result.status).toBe(2);
  });

  it("fails open on malformed stdin", () => {
    expect(run("{{{")).toMatchObject({ status: 0, stdout: "", stderr: "" });
  });
});
