import type { Envelope } from "@hook-harness/protocol";

/** One pull request to follow. */
export interface PullRequestTarget {
  /** `owner/name`. */
  repo: string;
  number: number;
}

/** What the stream and its hydration need: injectable for tests. */
export interface StreamsContext {
  githubToken: string;
  fetch: typeof fetch;
  signal: AbortSignal;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Backoff base. */
  intervalMs: number;
}

/** A CloudEvent as Event Streams sends it, checked at the boundary. */
export interface CloudEvent {
  id: string;
  type: string;
  time: string;
  data: { api_url: string; conclusion?: string };
}

/** What `streamPullRequestEvents` yields for one pull request. */
export type StreamBatch = { pullRequest: PullRequestTarget } & (
  | {
      events: Envelope[];
      /** True after a (re)attach that followed a break: events in between were lost. Sweep the API. */
      gap: boolean;
    }
  | { error: Error }
);
