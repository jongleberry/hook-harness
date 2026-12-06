import { NoEventSourceError } from "./errors.ts";

import type { PollEventsOptions } from "./poll.ts";
import type { SourceName } from "./streams/dedupe.ts";
import type { PullRequestTarget } from "./streams/types.ts";

export type { SourceName } from "./streams/dedupe.ts";

/** Why a source cannot serve this poll. */
export interface SourceUnavailable {
  source: SourceName;
  reason: string;
  error?: Error;
}

/** The `pollEvents` options that choose and feed its sources. */
export interface SourceOptions {
  /** Pull requests to follow through GitHub Event Streams. */
  pullRequests?: PullRequestTarget[];
  /** A GitHub token for Event Streams (see `resolveGitHubToken`); sent only to api.github.com. */
  githubToken?: string;
  /**
   * `"auto"` (default) uses every source the options set up: the relay with `url` and `token`,
   * Event Streams with `githubToken` and `pullRequests`. A list restricts it to those sources.
   */
  sources?: "auto" | SourceName[];
  /** Called once per source that cannot serve everything asked for; polling carries on. */
  onSourceUnavailable?: (info: SourceUnavailable) => void;
}

/** `pollEvents` options without the relay: `url`, `token` and `owner` optional, streams set up. */
export interface StreamsPollEventsOptions extends Omit<
  PollEventsOptions,
  "url" | "token" | "owner" | "githubToken" | "pullRequests"
> {
  url?: string;
  token?: string;
  /** Owners to report in the cursor; absent means the owners of `pullRequests`. */
  owner?: string | string[];
  githubToken: string;
  pullRequests: PullRequestTarget[];
}

export interface Plan {
  relay: boolean;
  streams: boolean;
}

/** Which sources run. Throws `NoEventSourceError` when none is set up. */
export function planSources(
  options: SourceOptions & { url?: string | undefined; token?: string | undefined },
): Plan {
  const { sources = "auto" } = options;
  const allowed = (name: SourceName): boolean => sources === "auto" || sources.includes(name);
  const plan = {
    relay: Boolean(options.url && options.token) && allowed("relay"),
    streams: Boolean(options.githubToken && options.pullRequests?.length) && allowed("streams"),
  };
  if (!plan.relay && !plan.streams) {
    throw new NoEventSourceError(
      "no event source: pass the relay's url and token, and/or githubToken with pullRequests " +
        "(see resolveClient and resolveGitHubToken)",
    );
  }
  return plan;
}
