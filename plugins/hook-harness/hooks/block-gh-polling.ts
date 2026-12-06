// PreToolUse hook (Bash): refuse commands that wait on GitHub by watching or polling, and route
// the agent to pr-shepherd or hook-harness. `gh event listen` (GitHub Event Streams) is allowed: it
// is pushed, not polled, and is separate from hook-harness. Plain Node, no dependencies, erasable TS only.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REASON = [
  "Do not wait on GitHub with `gh run watch` or a sleep/until/while loop around `gh`.",
  "- A PR's checks, reviews or comments: run `pr-shepherd <PR>`.",
  "  To wake once on a PR's checks or reviews instead: `gh event listen --resource <PR URL> --event com.github.pull_request.check_suite.status.changed.v1,com.github.pull_request.review.submitted.v1`, then read the PR. Comments send no event.",
  "- A workflow run on a branch, a deployment, a release, an external CI status, or a review requested from you: use hook-harness.",
  "  MCP `wait_for_events` / `get_events`, or `hook-harness wait --owner <owner> --on workflow:<name>@<branch> --since <time before the trigger>` run with Bash run_in_background.",
  "  See the hook-harness skill.",
  "Never fall back to sleep or polling.",
].join("\n");

// A command word: at the start, or after a separator, optionally behind env assignments or a wrapper.
const START = String.raw`(?:^|[;&|({\n\`]|\$\(|\s-c\s+["'])\s*(?:(?:until|while|if|then|do|else|elif|!)\s+)*(?:\w+=\S*\s+)*(?:(?:timeout\s+\S+|time|nohup|exec|command)\s+)*`;
// Inherited gh flags can appear before or between subcommands.
const GH_FLAGS = String.raw`(?:(?:-R|--repo)\s+\S+\s+|-\S+\s+)*`;
const GH_WATCH = new RegExp(String.raw`${START}gh\s+${GH_FLAGS}run\s+${GH_FLAGS}watch\b`);
const GH = new RegExp(String.raw`${START}gh\s`);
const SLEEP = new RegExp(String.raw`${START}sleep\s`);
const LOOP = new RegExp(String.raw`${START}(?:until|while)\s`, "g");
// `done` as a command word, so "the run is done" in an echo does not end the loop.
const DONE = /(?:^|[;&|\n])\s*done\b/g;
// `while read ...` walks items from input; it is not a wait.
const READ_LOOP = new RegExp(String.raw`${START}while\s+(?:IFS=\S*\s+)?read\b`);

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2\b/g;
const TEXT_ARG =
  /(--body|--title|--message|--notes|--description|-[bmt])(?:\s+|=)("(?:[^"\\]|\\.)*"|'[^']*')/g;

// Best effort: drop heredoc bodies and quoted --body/--title/-m/... values so prose that mentions
// `gh run watch` is not mistaken for a command. Other quoted text (bash -c "...") is still scanned.
function stripText(command: string): string {
  return command.replace(HEREDOC, "$3").replace(TEXT_ARG, "$1");
}

/** Returns the deny reason for a polling or watching command, or null to allow it. */
export function classify(command: string): string | null {
  const code = stripText(command);
  if (GH_WATCH.test(code)) return REASON;
  if (!GH.test(code)) return null;
  if (SLEEP.test(code)) return REASON;
  if (loops(code).some((loop) => GH.test(loop) && !READ_LOOP.test(loop))) return REASON;
  return null;
}

// Each `until`/`while` loop from its keyword to the next `done`, so a `gh` call counts only
// inside the loop it belongs to. Nested loops are approximated by the first `done`.
function loops(code: string): string[] {
  return [...code.matchAll(LOOP)].map((match) => {
    DONE.lastIndex = match.index + match[0].length;
    const done = DONE.exec(code);
    return code.slice(match.index, done ? done.index : code.length);
  });
}

/** Parses the hook JSON; any malformed input yields null so the hook fails open. */
export function commandOf(stdin: string): string | null {
  try {
    const command = JSON.parse(stdin)?.tool_input?.command;
    return typeof command === "string" ? command : null;
  } catch {
    return null;
  }
}

// Compare real paths: the plugin cache may reach the script through a symlink, and
// import.meta.main is missing on Node 24.0 and 24.1, which still run .ts files.
function isEntry(): boolean {
  const argv = process.argv[1];
  return argv !== undefined && realpathSync(argv) === fileURLToPath(import.meta.url);
}

if (isEntry()) {
  const command = commandOf(readFileSync(0, "utf8"));
  const reason = command === null ? null : classify(command);
  if (reason !== null) {
    process.stderr.write(`${reason}\n`);
    process.exit(2);
  }
}
