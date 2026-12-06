import type { EventFilter } from "@hook-harness/protocol";

/** Adds a `repo` condition to each filter (or a lone filter when none) unless it sets its own. */
export function withRepos(filters: EventFilter[], repos: string[]): EventFilter[] {
  if (repos.length === 0) return filters;
  return (filters.length > 0 ? filters : [{}]).map((filter) => ({ repo: repos, ...filter }));
}
