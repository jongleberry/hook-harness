// The public `hook-harness/client` entry: a stable API over the relay's `GET /events`.
// Everything exported here is documented in the README's "Client API" section.
export type { Envelope, EventFilter, EventsPage } from "@hook-harness/protocol";
export { resolveClient, type ClientConfig } from "./config.ts";
export {
  AuthError,
  BadRequestError,
  InvalidCursorError,
  NoEventSourceError,
  NotLoggedInError,
  OutOfScopeError,
  RelayError,
  StreamsError,
  StreamsUnavailableError,
  UnauthorizedError,
} from "./errors.ts";
export type {
  SourceName,
  SourceOptions,
  SourceUnavailable,
  StreamsPollEventsOptions,
} from "./plan.ts";
export { streamPullRequestEvents, type StreamPullRequestEventsOptions } from "./streams/stream.ts";
export {
  watchPullRequests,
  type PullRequestEvent,
  type PullRequestWake,
  type WatchPullRequestsOptions,
} from "./streams/watch.ts";
export { resolveGitHubToken, type RunGh } from "./streams/token.ts";
export type { PullRequestTarget, StreamBatch } from "./streams/types.ts";
export {
  fetchEventsPage,
  type Connection,
  type EventsQuery,
  type FetchEventsPageOptions,
} from "./events.ts";
export {
  pollEvents,
  pollPages,
  type EventsBatch,
  type PageResult,
  type PollEventsOptions,
  type PollPagesOptions,
} from "./poll.ts";
