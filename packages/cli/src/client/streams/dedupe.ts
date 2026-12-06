import type { Envelope } from "@hook-harness/protocol";

export type SourceName = "relay" | "streams";

const WINDOW_MS = 10 * 60_000;

/**
 * What identifies one real event in either source, or undefined when the envelope is too thin to
 * say (it then never matches). Reviews are keyed by their URL, check suites by their ID (the
 * relay's `prs` can be empty for forks), pull request events by head SHA and PR.
 */
function keyOf(event: Envelope): string | undefined {
  const { event: name, action, repo } = event;
  const anchor =
    name === "pull_request_review"
      ? event.url
      : name === "check_suite"
        ? event.checkSuiteId
        : event.headSha && `${event.headSha}#${event.prs[0]}`;
  return anchor ? [name, action, repo, anchor].join("|") : undefined;
}

/**
 * Cross-source dedupe for one run. A real event can arrive from both sources; each source's event
 * cancels at most one of the other's with the same key within ten minutes, so an event that
 * really happened twice (a check suite completing again) still arrives twice from one source.
 * Whichever source delivers first wins. Call with each batch's events; returns those to deliver.
 */
export function crossSourceDedupe(): (source: SourceName, events: Envelope[]) => Envelope[] {
  const seen: Record<SourceName, Array<{ key: string; at: number }>> = { relay: [], streams: [] };
  return (source, events) =>
    events.filter((event) => {
      const key = keyOf(event);
      if (!key) return true;
      const at = Date.parse(event.receivedAt);
      for (const name of ["relay", "streams"] as const) {
        seen[name] = seen[name].filter((entry) => Math.abs(entry.at - at) <= WINDOW_MS);
      }
      const other = seen[source === "relay" ? "streams" : "relay"];
      const match = other.findIndex((entry) => entry.key === key);
      if (match !== -1) {
        other.splice(match, 1);
        return false;
      }
      seen[source].push({ key, at });
      return true;
    });
}
